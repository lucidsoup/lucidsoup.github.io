// pluginhost — your own CLAP and VST3 plugins, played in a browser.
//
// A browser cannot load a .clap, a .vst3 or a .component. Those are native
// shared libraries, and nothing in any browser will dlopen one; it is not a gap
// to code around. So this does the dlopen, and the browser does the listening.
//
// It is also the web server. That is the whole trick, and it is not laziness:
//
//   - Safari refuses an http://127.0.0.1 subresource inside an https:// page as
//     mixed content. WebKit deviates from the spec here deliberately, so a page
//     on a public site cannot reach a local helper at all on Safari.
//   - Chrome 142 began gating public-site -> 127.0.0.1 behind a Local Network
//     Access permission prompt, which replaced Private Network Access.
//
// Serve the page from the same place that answers the audio calls and both
// problems are simply absent: one origin, no mixed content, no prompt, no CORS.
// The page you get at http://127.0.0.1:7777 is the same file in this folder.
//
// This file owns the parts that are the same whatever format a plugin is in:
// the HTTP, the preroll, the latency compensation, the block splitting and the
// channel mapping. clap_backend.c and vst3_backend.c own the rest. compat.c
// hides what differs between Windows, Linux and macOS; control.c and the
// input_*.c files are the opt-in remote control.
//
// It also serves the SoupJam site (--site), so SoupJam can host plugins and
// receive remote control from the same origin, for the same reasons as above.
//
// Build: make        (fetches the MIT CLAP and BSD VST3 headers, then builds)
//        make win    (the same, as pluginhost.exe, with mingw-w64)
// Run:   ./pluginhost

#include <ctype.h>
#include <errno.h>
#include <math.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "control.h"
#include "video.h"
#include "host.h"

#define MAX_BODY (384u * 1024u * 1024u)
#define MAX_FRAMES (48000u * 60u * 12u)

int verbose = 0;

void say(const char *fmt, ...) {
   va_list ap;
   va_start(ap, fmt);
   vfprintf(stderr, fmt, ap);
   va_end(ap);
   fputc('\n', stderr);
}

void *xmalloc(size_t n) {
   void *p = malloc(n ? n : 1);
   if (!p) {
      say("out of memory");
      exit(1);
   }
   return p;
}
char *xstrdup(const char *s) {
   if (!s) s = "";
   size_t n = strlen(s) + 1;
   char  *p = xmalloc(n);
   memcpy(p, s, n);
   return p;
}
bool ends_with(const char *s, const char *suf) {
   size_t a = strlen(s), b = strlen(suf);
#if defined(_WIN32)
   return a >= b && !_stricmp(s + a - b, suf);  // Thing.VST3 is one too
#else
   return a >= b && !strcmp(s + a - b, suf);
#endif
}

char *path_join(const char *dir, const char *name) {
   size_t a = strlen(dir), b = strlen(name);
   char  *p = xmalloc(a + b + 2);
   memcpy(p, dir, a);
   size_t at = a;
   if (a && dir[a - 1] != '/' && dir[a - 1] != '\\') p[at++] = PATH_SEP_S[0];
   memcpy(p + at, name, b + 1);
   return p;
}

char *first_file_in(const char *dir, const char *suffix) {
   Dir *d = dir_open(dir);
   if (!d) return NULL;
   char       *any = NULL, *best = NULL;
   const char *name;
   while (!best && (name = dir_next(d))) {
      if (name[0] == '.') continue;
      char *p = path_join(dir, name);
      if (!is_file(p)) {
         free(p);
      } else if (suffix && ends_with(name, suffix)) {
         best = p;
      } else if (!any) {
         any = p;
      } else {
         free(p);
      }
   }
   dir_close(d);
   if (best) {
      free(any);
      return best;
   }
   return any;
}

int dirs_under_env(const char *env, const char *sub, char **out, int n, int max) {
   char *base = env_get(env);
   if (base && n < max) out[n++] = path_join(base, sub);
   free(base);
   return n;
}

int dirs_from_list_env(const char *env, char **out, int n, int max) {
   char *list = env_get(env);
   if (!list) return n;
   char sep = path_list_sep();
   for (char *t = list; *t && n < max;) {
      char *end = strchr(t, sep);
      if (end) *end = 0;
      if (*t) out[n++] = xstrdup(t);
      if (!end) break;
      t = end + 1;
   }
   free(list);
   return n;
}

// ---------------------------------------------------------------- growable text

static void buf_need(Buf *b, size_t extra) {
   if (b->len + extra + 1 <= b->cap) return;
   size_t cap = b->cap ? b->cap : 256;
   while (cap < b->len + extra + 1) cap *= 2;
   b->s = realloc(b->s, cap);
   if (!b->s) {
      say("out of memory");
      exit(1);
   }
   b->cap = cap;
}
void buf_add(Buf *b, const char *s, size_t n) {
   buf_need(b, n);
   memcpy(b->s + b->len, s, n);
   b->len += n;
   b->s[b->len] = 0;
}
void buf_str(Buf *b, const char *s) { buf_add(b, s, strlen(s)); }
void buf_fmt(Buf *b, const char *fmt, ...) {
   char    tmp[1024];
   va_list ap;
   va_start(ap, fmt);
   int n = vsnprintf(tmp, sizeof tmp, fmt, ap);
   va_end(ap);
   if (n > 0) buf_add(b, tmp, (size_t)n < sizeof tmp ? (size_t)n : sizeof tmp - 1);
}
// A JSON string. Control characters have to go somewhere, and \u00xx is the only
// escape that is always legal, so everything below a space takes that route.
void buf_json(Buf *b, const char *s) {
   buf_str(b, "\"");
   for (const unsigned char *p = (const unsigned char *)(s ? s : ""); *p; p++) {
      switch (*p) {
      case '"': buf_str(b, "\\\""); break;
      case '\\': buf_str(b, "\\\\"); break;
      case '\n': buf_str(b, "\\n"); break;
      case '\r': buf_str(b, "\\r"); break;
      case '\t': buf_str(b, "\\t"); break;
      default:
         if (*p < 0x20)
            buf_fmt(b, "\\u%04x", *p);
         else
            buf_add(b, (const char *)p, 1);
      }
   }
   buf_str(b, "\"");
}

// ------------------------------------------------------------------- the scan

static const Backend *backends[] = {&clap_backend, &vst3_backend};
#define NBACKENDS ((int)(sizeof backends / sizeof *backends))

static Found *found = NULL;
static int    nfound = 0, cfound = 0;

static void probe_write(const Found *f);
static bool probing(void);
static int  port;

void found_push(Found f) {
   if (probing()) {
      probe_write(&f);
      return;
   }
   if (nfound == cfound) {
      cfound = cfound ? cfound * 2 : 16;
      found = realloc(found, (size_t)cfound * sizeof *found);
      if (!found) exit(1);
   }
   found[nfound++] = f;
}

// Opening a plugin runs its code, and among a hundred of them one will crash,
// hang or put up a dialog. So each file is opened first in a copy of
// this program (--probe) that may die without taking anything with it, and what
// it found is remembered until the file changes.
typedef struct {
   char          *path;
   const Backend *be;
   uint64_t       stamp;
   char          *text;  // what the probe wrote: one line per plugin
   bool           known; // text came from the notes of an earlier start
   bool           slow;  // nothing came out in time: worth a second, longer look
} Bundle;

static Bundle *bundles = NULL;
static int     nbundles = 0, cbundles = 0;
static char   *self_path = NULL;
static FILE   *probe_out = NULL;

static bool probing(void) { return probe_out != NULL; }

// Why a file gave no plugin. In a probe it goes into the notes as a "!" line, so
// the page can say it; a line without tabs is no plugin to read_found.
void skipped(const char *path, const char *why) {
   say("  skipped %s: %s", path, why);
   if (!probe_out) return;
   fputc('!', probe_out);
   for (const char *s = why; *s; s++) fputc((unsigned char)*s < 0x20 ? ' ' : *s, probe_out);
   fputc('\n', probe_out);
   fflush(probe_out);
}

// The folders that were looked in, and how many older VST2 files (.dll) lie there.
static char *looked[256];
static int   nlooked = 0, vst2_n = 0;

static void bundle_add(const char *path, const Backend *be) {
   for (int i = 0; i < nbundles; i++)
      if (!strcmp(bundles[i].path, path)) return;
   if (nbundles == cbundles) {
      cbundles = cbundles ? cbundles * 2 : 64;
      bundles = realloc(bundles, (size_t)cbundles * sizeof *bundles);
      if (!bundles) exit(1);
   }
   Bundle b = {.path = xstrdup(path), .be = be};
   // A bundle folder keeps its date when the plugin inside is updated.
#if defined(_WIN32)
   char *in = path_join(path, "Contents\\x86_64-win");
#elif defined(__APPLE__)
   char *in = path_join(path, "Contents/MacOS");
#else
   char *in = path_join(path, "Contents/x86_64-linux");
#endif
   b.stamp = file_stamp(path) ^ (file_stamp(in) * 3u);
   free(in);
   bundles[nbundles++] = b;
}

static void scan_dir(const char *dir, int depth) {
   if (depth > 6) return;
   Dir *d = dir_open(dir);
   if (!d) return;
   const char *name;
   while ((name = dir_next(d))) {
      // A path too long to hold is a path we decline to guess at.
      if (strlen(dir) + strlen(name) > 4000) continue;
      char          *p = path_join(dir, name);
      const Backend *owner = NULL;
      for (int i = 0; i < NBACKENDS; i++)
         if (backends[i]->claims(name)) owner = backends[i];
      if (owner)
         bundle_add(p, owner);
      else if (is_dir(p))
         scan_dir(p, depth + 1);
#if defined(_WIN32)
      else if (ends_with(name, ".dll"))
         vst2_n++;
#endif
      free(p);
   }
   dir_close(d);
}

static void scan_one(const char *path) {
   for (int i = 0; i < NBACKENDS; i++)
      if (backends[i]->claims(path)) {
         bundle_add(path, backends[i]);
         return;
      }
   if (is_dir(path)) {
      if (nlooked < 256) looked[nlooked++] = xstrdup(path);
      scan_dir(path, 0);
   } else
      say("  not a directory, a .clap or a .vst3: %s", path);
}

// One plugin per line, tab-separated. Written as each is found and flushed at
// once, so a plugin that crashes on the way out still counts.
static void probe_field(const char *s) {
   for (; s && *s; s++) fputc((unsigned char)*s < 0x20 ? ' ' : *s, probe_out);
}
static void probe_write(const Found *f) {
   const char *v[] = {f->id, f->name, f->vendor, f->version, f->descr, f->features, f->dso};
   for (int i = 0; i < 7; i++) {
      if (i) fputc('\t', probe_out);
      probe_field(v[i]);
   }
   fputc('\n', probe_out);
   fflush(probe_out);
}

static void read_found(const Bundle *b) {
   char *copy = xstrdup(b->text), *line = copy;
   while (line && *line) {
      char *eol = strchr(line, '\n');
      if (!eol) break;  // cut off halfway: not to be trusted
      *eol = 0;
      char *f[7];
      int   n = 0;
      for (char *p = line; n < 7; p++) {
         f[n++] = p;
         p = strchr(p, '\t');
         if (!p) break;
         *p = 0;
      }
      bool dup = false;
      for (int i = 0; n == 7 && i < nfound; i++)
         if (!strcmp(found[i].id, f[0])) dup = true;
      if (n == 7 && f[0][0] && !dup) {
         Found got = {.bundle = xstrdup(b->path), .dso = xstrdup(f[6]), .id = xstrdup(f[0]),
                      .name = xstrdup(f[1]), .vendor = xstrdup(f[2]), .version = xstrdup(f[3]),
                      .descr = xstrdup(f[4]), .features = xstrdup(f[5]), .be = b->be};
         found_push(got);
      }
      line = eol + 1;
   }
   free(copy);
}

static bool path_same(const char *a, const char *b) {
#if defined(_WIN32)
   return !_stricmp(a, b);
#else
   return !strcmp(a, b);
#endif
}

static char *slurp(const char *path) {
   FILE *f = file_open(path, "rb");
   if (!f) return NULL;
   Buf    b = {0};
   char   tmp[4096];
   size_t n;
   while ((n = fread(tmp, 1, sizeof tmp, f)) > 0) buf_add(&b, tmp, n);
   fclose(f);
   return b.s ? b.s : xstrdup("");
}

#define PROBE_MS 25000
#define PROBE_AGAIN_MS 45000
#define AGAIN_FOR_MS 120000
#define PROBERS 6
#define NOTES_HEAD "soupjam-plugins 1\n"

static Mutex probe_mu;
static int   probe_next = 0, probe_left = 0;
static bool  probe_again = false;    // the second, slower look at what gave nothing
static uint64_t probe_until = 0;
static char *probe_dir = NULL;

static void prober(void *arg) {
   (void)arg;
   for (;;) {
      mutex_lock(&probe_mu);
      while (probe_next < nbundles && !(probe_again ? bundles[probe_next].slow : !bundles[probe_next].text)) probe_next++;
      if (probe_again && now_ms() > probe_until) probe_next = nbundles;
      int i = probe_next < nbundles ? probe_next++ : -1;
      if (i < 0) probe_left--;
      mutex_unlock(&probe_mu);
      if (i < 0) return;
      char name[64];
      snprintf(name, sizeof name, "probe-%d-%d.txt", port, i);
      char *out = path_join(probe_dir, name);
      run_probe(self_path, bundles[i].path, out, probe_again ? PROBE_AGAIN_MS : PROBE_MS);
      char *t = slurp(out);
      file_remove(out);
      free(out);
      bundles[i].slow = !t || !t[0];
      if (bundles[i].slow) {
         free(t);
         t = xstrdup("!it crashed or did not answer while it opened\n");
      }
      if (!strchr(t, '\t')) say("  no usable plugin in %s", bundles[i].path);
      free(bundles[i].text);
      bundles[i].text = t;
   }
}

// The notes: "=stamp<TAB>path" and then that file's plugin lines.
static void notes_read(const char *file) {
   char *all = slurp(file);
   if (!all || strncmp(all, NOTES_HEAD, strlen(NOTES_HEAD))) {
      free(all);
      return;
   }
   char *p = all + strlen(NOTES_HEAD);
   while (p && *p == '=') {
      char *eol = strchr(p, '\n'), *tab = strchr(p, '\t');
      if (!eol || !tab || tab > eol) break;
      *eol = 0;
      char *body = eol + 1, *next = body;
      while (*next && *next != '=') {
         char *e = strchr(next, '\n');
         next = e ? e + 1 : next + strlen(next);
      }
      uint64_t stamp = strtoull(p + 1, NULL, 16);
      for (int i = 0; i < nbundles; i++)
         // Nothing at all noted: an older helper gave up on it without a reason. Look again.
         if (next > body && !bundles[i].text && bundles[i].stamp == stamp && !strcmp(bundles[i].path, tab + 1)) {
            char *t = xmalloc((size_t)(next - body) + 1);
            memcpy(t, body, (size_t)(next - body));
            t[next - body] = 0;
            bundles[i].text = t;
            bundles[i].known = true;
         }
      p = next;
   }
   free(all);
}

static void notes_write(const char *file) {
   FILE *f = file_open(file, "wb");
   if (!f) return;
   fputs(NOTES_HEAD, f);
   for (int i = 0; i < nbundles; i++)
      if (bundles[i].text)
         fprintf(f, "=%llx\t%s\n%s", (unsigned long long)bundles[i].stamp, bundles[i].path,
                 bundles[i].slow && !probe_again ? "" : bundles[i].text);  // still to be looked at again
   fclose(f);
}

static void probe_all(int probers) {
   probe_next = 0;
   probe_left = probers;
   for (int i = 0; i < probers; i++)
      if (!thread_start(prober, NULL)) {
         mutex_lock(&probe_mu);
         probe_left--;
         mutex_unlock(&probe_mu);
      }
   for (bool busy = true; busy;) {
      sleep_ms(50);
      mutex_lock(&probe_mu);
      busy = probe_left > 0;
      mutex_unlock(&probe_mu);
   }
}

static void scan_all(char **extra, int nextra, bool usual, bool rescan) {
   for (int i = 0; usual && i < NBACKENDS; i++) {
      char *dirs[256];
      int   n = backends[i]->dirs(dirs, 256);
      for (int k = 0; k < n; k++) {
         bool again = !is_dir(dirs[k]);
         for (int j = 0; j < nlooked && !again; j++) again = path_same(looked[j], dirs[k]);
         if (!again && nlooked < 256) {
            looked[nlooked++] = xstrdup(dirs[k]);
            scan_dir(dirs[k], 0);
         }
         free(dirs[k]);
      }
   }
   for (int i = 0; i < nextra; i++) scan_one(extra[i]);

   probe_dir = notes_dir();
   if (!probe_dir || !self_path) {
      for (int i = 0; i < nbundles; i++) bundles[i].be->scan(bundles[i].path, bundles[i].be);
      return;
   }
   char *notes = path_join(probe_dir, "plugins.txt");
   if (usual && !rescan) notes_read(notes);
   int fresh = 0;
   for (int i = 0; i < nbundles; i++)
      if (!bundles[i].text) fresh++;
   if (fresh) {
      say("pluginhost: looking at %d new or changed plugin file%s. The first time takes a while.",
          fresh, fresh == 1 ? "" : "s");
      mutex_init(&probe_mu);
      probe_all(PROBERS);
      // On a cold start six at a time, with a virus scanner reading along, a big
      // plugin can miss its time. Two at a time and longer, it usually makes it.
      bool slow = false;
      for (int i = 0; i < nbundles; i++) slow = slow || bundles[i].slow;
      if (slow) {
         say("pluginhost: looking once more at the ones that did not answer…");
         if (usual) notes_write(notes);   // closing the window now loses nothing
         probe_again = true;
         probe_until = now_ms() + AGAIN_FOR_MS;
         probe_all(2);
      }
      if (usual) notes_write(notes);
   }
   free(notes);
   for (int i = 0; i < nbundles; i++)
      if (bundles[i].text) read_found(&bundles[i]);
}

// --probe FILE OUT: open one plugin file, write down what is in it, and leave.
static int probe_main(const char *path, const char *out) {
   probe_out = file_open(out, "wb");
   if (!probe_out) return 1;
   plugin_thread_init();
   for (int i = 0; i < NBACKENDS; i++)
      if (backends[i]->claims(path)) backends[i]->scan(path, backends[i]);
   if (!ftell(probe_out)) skipped(path, "there is no plug-in in it");   // came back, so not a crash
   fclose(probe_out);
   quit_now(0);
   return 0;
}

// ----------------------------------------------------------- the loaded plugin

static const Backend *cur_be = NULL;
static char          *cur_id = NULL;

static Found *find_by_id(const char *id) {
   for (int i = 0; i < nfound; i++)
      if (!strcmp(found[i].id, id)) return &found[i];
   return NULL;
}

// Returns NULL on success, or a sentence for the page to show.
static const char *load(const char *id, double rate) {
   Found *f = find_by_id(id);
   if (!f) return "No plugin with that id was found in the scan.";
   // Two formats, one slot: whatever else was open has to go first, or two
   // plugins would be holding audio buffers that only one render will drive.
   if (cur_be && cur_be != f->be) {
      cur_be->unload();
      free(cur_id);
      cur_id = NULL;
      cur_be = NULL;
   }
   const char *err = f->be->load(f, rate);
   if (err) {
      cur_be = NULL;
      free(cur_id);
      cur_id = NULL;
      return err;
   }
   // Many plugins finish loading (presets, samples) through posted messages.
   if (!cur_id || strcmp(cur_id, id)) plugin_pump(300);
   cur_be = f->be;
   free(cur_id);
   cur_id = xstrdup(id);
   return NULL;
}

static void unload_current(void) {
   if (cur_be) cur_be->unload();
   cur_be = NULL;
   free(cur_id);
   cur_id = NULL;
}

// ------------------------------------------------------------------ rendering

static int evt_cmp(const void *a, const void *b) {
   uint32_t x = ((const Evt *)a)->time, y = ((const Evt *)b)->time;
   return x < y ? -1 : x > y ? 1 : 0;
}

double  song_bpm = 0;
int64_t song_pos = 0;

static const char *render(const Req *rq, Res *out) {
   const char *err = load(rq->id, (double)rq->rate);
   if (err) return err;
   const Backend *be = cur_be;

   uint32_t in_ch = be->in_channels(), out_ch = be->out_channels();
   // A plugin with lookahead reports its latency, and its output arrives that
   // many frames late. Two different offsets, and conflating them shifts the
   // whole render by exactly that latency: the caller's audio goes IN after the
   // preroll, but comes OUT the plugin's latency later than that.
   uint32_t lat = be->latency();
   if (lat > rq->rate * 10u) lat = 0;  // a nonsense figure is worse than none
   uint32_t in_off = PREROLL;
   uint32_t out_off = PREROLL + lat;
   uint32_t total = out_off + rq->frames;

   float **inbuf = NULL;
   if (in_ch) {
      inbuf = xmalloc(in_ch * sizeof *inbuf);
      for (uint32_t c = 0; c < in_ch; c++) inbuf[c] = xmalloc(BLOCK * sizeof(float));
   }
   float **outbuf = xmalloc(out_ch * sizeof *outbuf);
   for (uint32_t c = 0; c < out_ch; c++) outbuf[c] = xmalloc(BLOCK * sizeof(float));

   out->channels = out_ch;
   out->frames = rq->frames;
   out->data = xmalloc((size_t)out_ch * rq->frames * sizeof(float) + 4);
   memset(out->data, 0, (size_t)out_ch * rq->frames * sizeof(float));

   // --- the whole event list, in absolute frames, sorted
   uint32_t nev = rq->nparams + rq->nnotes * 2;
   Evt     *evs = xmalloc((nev ? nev : 1) * sizeof *evs);
   Evt     *blk = xmalloc((nev ? nev : 1) * sizeof *blk);
   uint32_t n = 0;
   for (uint32_t i = 0; i < rq->nparams; i++) {
      Evt *e = &evs[n++];
      memset(e, 0, sizeof *e);
      e->kind = EVT_PARAM;
      e->time = 0;  // before any audio, so smoothing settles in the preroll
      e->param_id = rq->params[i].id;
      e->value = rq->params[i].value;
   }
   for (uint32_t i = 0; i < rq->nnotes; i++) {
      const NoteHit *h = &rq->notes[i];
      Evt           *on = &evs[n++];
      memset(on, 0, sizeof *on);
      on->kind = EVT_NOTE_ON;
      on->time = in_off + h->start;
      on->key = h->key;
      on->channel = h->channel;
      on->value = h->velocity;
      on->note_id = (int32_t)i;
      Evt *off = &evs[n++];
      *off = *on;
      off->kind = EVT_NOTE_OFF;
      off->time = in_off + h->start + h->length;
      off->value = 0;
   }
   nev = n;
   qsort(evs, nev, sizeof *evs, evt_cmp);

   plugin_pump(0);
   be->begin();

   bool     okay = true;
   uint32_t cursor = 0;
   for (uint32_t pos = 0; pos < total && okay; pos += BLOCK) {
      uint32_t len = total - pos < BLOCK ? total - pos : BLOCK;

      // Input: silence through the preroll, then the caller's audio, duplicated
      // or dropped as needed to match however many channels the plugin asked for.
      for (uint32_t c = 0; c < in_ch; c++) {
         float *dst = inbuf[c];
         for (uint32_t i = 0; i < len; i++) {
            int64_t src = (int64_t)pos + i - (int64_t)in_off;
            if (!rq->in || src < 0 || src >= rq->frames) {
               dst[i] = 0.f;
            } else {
               uint32_t sc = rq->channels ? c % rq->channels : 0;
               dst[i] = rq->in[(size_t)sc * rq->frames + (size_t)src];
            }
         }
      }
      for (uint32_t c = 0; c < out_ch; c++) memset(outbuf[c], 0, len * sizeof(float));

      uint32_t nblk = 0;
      while (cursor < nev && evs[cursor].time < pos + len) {
         blk[nblk] = evs[cursor];
         blk[nblk].time = evs[cursor].time > pos ? evs[cursor].time - pos : 0;
         nblk++;
         cursor++;
      }

      if ((pos / BLOCK) % 32 == 0) plugin_pump(0);
      song_pos = pos > in_off ? (int64_t)(pos - in_off) : 0;
      okay = be->process(blk, nblk, in_ch ? inbuf : NULL, outbuf, len);
      if (!okay) break;

      // Keep only what lines up with the caller's audio.
      for (uint32_t i = 0; i < len; i++) {
         int64_t dst = (int64_t)pos + i - (int64_t)out_off;
         if (dst < 0 || dst >= rq->frames) continue;
         for (uint32_t c = 0; c < out_ch; c++)
            out->data[(size_t)c * rq->frames + (size_t)dst] = outbuf[c][i];
      }
   }
   be->end();
   out->status = okay ? 1 : 0;

   for (uint32_t c = 0; c < in_ch; c++) free(inbuf[c]);
   free(inbuf);
   for (uint32_t c = 0; c < out_ch; c++) free(outbuf[c]);
   free(outbuf);
   free(evs);
   free(blk);

   if (!okay) {
      free(out->data);
      out->data = NULL;
      const char *why = be->complaint();
      return (why && *why) ? why : "The plugin reported an error while processing.";
   }
   return NULL;
}

// ----------------------------------------------------------------- HTTP plumbing

static char  token[129];
static int   port = 7777;
static bool  port_given = false;  // --port: that one or none
static char *page_path = NULL;
static char *site_root = NULL;  // path_real of the site folder, or NULL for none

static void gen_token(void) {
   unsigned char raw[24];
   if (!random_bytes(raw, sizeof raw)) {
      say("cannot get random bytes for the token");
      exit(1);
   }
   for (int i = 0; i < 24; i++) snprintf(token + i * 2, 3, "%02x", raw[i]);
   token[48] = 0;
}

static bool send_all(sock_t fd, const void *p, size_t n) {
   const char *b = p;
   while (n) {
      long w = sock_send(fd, b, n);
      if (w <= 0) return false;
      b += w;
      n -= (size_t)w;
   }
   return true;
}

// A reply is built first and sent afterwards, by whichever thread owns the
// connection. That is what lets the plugin thread hand back a finished render
// and go straight on to the next job, instead of waiting on a slow client.
typedef struct {
   int         code;
   const char *status, *ctype;
   char       *body;  // owned
   size_t      len;
   char        extra[640];  // further header lines, each ending in \r\n
} Reply;

static void reply_take(Reply *r, int code, const char *status, const char *ctype, void *body,
                       size_t len) {
   free(r->body);
   r->code = code;
   r->status = status;
   r->ctype = ctype;
   r->body = body;
   r->len = len;
}
static void reply(Reply *r, int code, const char *status, const char *ctype, const void *body,
                  size_t len) {
   char *copy = xmalloc(len + 1);
   if (len) memcpy(copy, body, len);
   reply_take(r, code, status, ctype, copy, len);
}
static void reply_json(Reply *r, Buf *b) {
   reply_take(r, 200, "OK", "application/json; charset=utf-8", b->s, b->len);
   b->s = NULL;
}
static void reply_error(Reply *r, int code, const char *status, const char *msg) {
   Buf b = {0};
   buf_str(&b, "{\"error\":");
   buf_json(&b, msg);
   buf_str(&b, "}");
   reply_take(r, code, status, "application/json; charset=utf-8", b.s, b.len);
}

static void reply_send(sock_t fd, Reply *r) {
   char h[1536];
   int  hn = snprintf(h, sizeof h,
                      "HTTP/1.1 %d %s\r\n"
                      "content-type: %s\r\n"
                      "content-length: %zu\r\n"
                      "cache-control: no-store\r\n"
                      "connection: close\r\n"
                      // This page talks to a program that loads native code and can
                      // drive the mouse. It has no business being framed by, fetched
                      // from, or holding a window reference to anywhere else.
                      "x-content-type-options: nosniff\r\n"
                      "x-frame-options: DENY\r\n"
                      "cross-origin-opener-policy: same-origin\r\n"
                      "cross-origin-resource-policy: same-origin\r\n"
                      "referrer-policy: no-referrer\r\n"
                      "%s"
                      "\r\n",
                      r->code, r->status, r->ctype ? r->ctype : "text/plain; charset=utf-8",
                      r->len, r->extra);
   if (hn > 0 && hn < (int)sizeof h && send_all(fd, h, (size_t)hn) && r->len)
      send_all(fd, r->body, r->len);
   free(r->body);
   r->body = NULL;
}

static bool ieq_n(const char *a, const char *b, size_t n) {
   for (size_t i = 0; i < n; i++)
      if (tolower((unsigned char)a[i]) != tolower((unsigned char)b[i])) return false;
   return true;
}

static const char *hdr_get(const char *head, const char *name, char *out, size_t cap) {
   size_t nlen = strlen(name);
   for (const char *l = head; l && *l;) {
      const char *eol = strstr(l, "\r\n");
      if (!eol || eol == l) break;
      if ((size_t)(eol - l) > nlen && ieq_n(l, name, nlen) && l[nlen] == ':') {
         const char *v = l + nlen + 1;
         while (v < eol && (*v == ' ' || *v == '\t')) v++;
         size_t n = (size_t)(eol - v);
         if (n >= cap) n = cap - 1;
         memcpy(out, v, n);
         out[n] = 0;
         return out;
      }
      l = eol + 2;
   }
   return NULL;
}

static int unhex(int c) {
   if (c >= '0' && c <= '9') return c - '0';
   if (c >= 'a' && c <= 'f') return c - 'a' + 10;
   if (c >= 'A' && c <= 'F') return c - 'A' + 10;
   return -1;
}

// One query value, %-decoded once. A name must match whole: "id" is not "xid".
static bool query_get(const char *query, const char *name, char *out, size_t cap) {
   size_t nlen = strlen(name);
   for (const char *p = query; p && *p;) {
      const char *end = strchr(p, '&');
      if (!end) end = p + strlen(p);
      if ((size_t)(end - p) > nlen && !strncmp(p, name, nlen) && p[nlen] == '=') {
         size_t k = 0;
         for (const char *s = p + nlen + 1; s < end && k < cap - 1; s++) {
            if (*s == '%' && s + 2 < end && unhex(s[1]) >= 0 && unhex(s[2]) >= 0) {
               out[k++] = (char)(unhex(s[1]) * 16 + unhex(s[2]));
               s += 2;
            } else {
               out[k++] = *s == '+' ? ' ' : *s;
            }
         }
         out[k] = 0;
         return true;
      }
      p = *end ? end + 1 : end;
   }
   return false;
}

// Everything that replaces a marker with the token. Every occurrence, not the
// first: a page that names its marker twice should not leak the literal.
static void replace_all(Buf *b, const char *mark, const char *with) {
   if (!b->s || !strstr(b->s, mark)) return;
   Buf         o = {0};
   const char *at = b->s, *hit;
   size_t      ml = strlen(mark);
   while ((hit = strstr(at, mark))) {
      buf_add(&o, at, (size_t)(hit - at));
      buf_str(&o, with);
      at = hit + ml;
   }
   buf_add(&o, at, b->len - (size_t)(at - b->s));
   free(b->s);
   *b = o;
}

// Would handing the token to this request put it somewhere a foreign page can
// read it? The browser says where a request comes from in Sec-Fetch-*. A
// top-level navigation is fine from anywhere: another site cannot read the
// document it opened. A script, style or frame load from another site is not,
// because a <script src> of ours on their page would run with the token in
// their globals. No Sec-Fetch-Site at all is an older browser or a local tool,
// and a local tool could read the page anyway.
static bool may_hold_token(const char *head) {
   char site[64], mode[64], dest[64];
   if (!hdr_get(head, "sec-fetch-site", site, sizeof site)) return true;
   if (!strcmp(site, "same-origin") || !strcmp(site, "none")) return true;
   return hdr_get(head, "sec-fetch-mode", mode, sizeof mode) && !strcmp(mode, "navigate") &&
          hdr_get(head, "sec-fetch-dest", dest, sizeof dest) && !strcmp(dest, "document");
}

// ------------------------------------------------------- the SoupJam website
//
// One website may use this helper, and only after the person at this computer
// said yes in a window that belongs to this program. That yes makes a key for
// the site. The key is not the token: it works together with the site's Origin
// only, which a browser sets and a page cannot fake, and "disconnect" ends it.
// It is kept in the notes folder, so the answer lasts longer than one start.

#define SITE_ORIGIN "https://www.lucidsoup.com"

static Mutex site_mu;
static char  site_key[49];  // empty: not connected
static bool  site_asking = false;

static char *site_key_file(void) {
   char *d = notes_dir();
   if (!d) return NULL;
   char *f = path_join(d, "website-key.txt");
   free(d);
   return f;
}

static void site_setup(void) {
   mutex_init(&site_mu);
   char *path = site_key_file();
   FILE *f = path ? file_open(path, "rb") : NULL;
   if (f) {
      char k[49] = {0};
      if (fread(k, 1, 48, f) == 48 && strspn(k, "0123456789abcdef") == 48)
         memcpy(site_key, k, sizeof k);
      fclose(f);
   }
   free(path);
}

// With site_mu held. An empty key empties the file.
static void site_key_save(void) {
   char *path = site_key_file();
   FILE *f = path ? file_open(path, "wb") : NULL;
   if (f) {
      fputs(site_key, f);
      fclose(f);
   }
   free(path);
}

// Takes as long for a wrong key as for a right one, so the time says nothing.
static bool same_secret(const char *a, const char *b) {
   size_t n = strlen(b);
   if (strlen(a) != n) return false;
   unsigned char d = 0;
   for (size_t i = 0; i < n; i++) d |= (unsigned char)(a[i] ^ b[i]);
   return d == 0;
}

static bool site_key_ok(const char *k) {
   mutex_lock(&site_mu);
   bool ok = site_key[0] && same_secret(k, site_key);
   mutex_unlock(&site_mu);
   return ok;
}

static void route_connect(Reply *r) {
   mutex_lock(&site_mu);
   bool busy = site_asking;
   site_asking = true;
   mutex_unlock(&site_mu);
   if (busy) {
      reply_error(r, 409, "Conflict", "The question is already on the screen.");
      return;
   }
   // The words are fixed here. Nothing the page sends is shown.
   int yes = ask_owner("SoupJam helper",
                       "Connect to SoupJam on www.lucidsoup.com?\n\n"
                       "The website can then see which plug-ins you have and play them in your jam. "
                       "Screen control still asks you separately.\n\n"
                       "Say yes only if you just pushed \"Connect my helper\". "
                       "You can disconnect in SoupJam at any time.");
   char key[49] = {0};
   mutex_lock(&site_mu);
   if (yes > 0) {
      if (!site_key[0]) {
         unsigned char raw[24];
         if (random_bytes(raw, sizeof raw)) {
            for (int i = 0; i < 24; i++) snprintf(site_key + i * 2, 3, "%02x", raw[i]);
            site_key_save();
         }
      }
      memcpy(key, site_key, sizeof key);
   }
   site_asking = false;
   mutex_unlock(&site_mu);
   if (key[0]) {
      say("pluginhost: connected to SoupJam on www.lucidsoup.com");
      Buf b = {0};
      buf_fmt(&b, "{\"ok\":true,\"key\":\"%s\"}", key);
      reply_json(r, &b);
   } else if (yes == 0) {
      reply_error(r, 403, "Forbidden", "The answer on this computer was no.");
   } else {
      reply_error(r, 503, "Service Unavailable", "The helper cannot show its question on this system.");
   }
}

// ------------------------------------------------------------- the site files

static const struct {
   const char *ext, *type;
} file_types[] = {
   {".html", "text/html; charset=utf-8"},
   {".js", "text/javascript; charset=utf-8"},
   {".mjs", "text/javascript; charset=utf-8"},
   {".css", "text/css; charset=utf-8"},
   {".json", "application/json; charset=utf-8"},
   {".webmanifest", "application/manifest+json; charset=utf-8"},
   {".svg", "image/svg+xml"},
   {".png", "image/png"},
   {".jpg", "image/jpeg"},
   {".jpeg", "image/jpeg"},
   {".gif", "image/gif"},
   {".webp", "image/webp"},
   {".ico", "image/x-icon"},
   {".woff", "font/woff"},
   {".woff2", "font/woff2"},
   {".ttf", "font/ttf"},
   {".otf", "font/otf"},
   {".wasm", "application/wasm"},
   {".wav", "audio/wav"},
   {".mp3", "audio/mpeg"},
   {".ogg", "audio/ogg"},
   {".txt", "text/plain; charset=utf-8"},
};

static const char *type_of(const char *name) {
   const char *dot = strrchr(name, '.');
   if (!dot) return NULL;
   size_t n = strlen(dot);
   for (size_t i = 0; i < sizeof file_types / sizeof *file_types; i++)
      if (strlen(file_types[i].ext) == n && ieq_n(dot, file_types[i].ext, n))
         return file_types[i].type;
   return NULL;
}

#define MAX_URL_PATH 512
#define MAX_FILE (64u * 1024u * 1024u)

// %xx decoded exactly once. False for a broken escape or a decoded NUL. What
// comes out is checked as it stands; it is never decoded again, so %252e stays
// the four characters "%2e" and is then refused for containing '%'.
static bool url_decode(const char *in, char *out, size_t cap) {
   size_t k = 0;
   for (const char *s = in; *s; s++) {
      if (k + 1 >= cap) return false;
      if (*s == '%') {
         int hi = unhex(s[1]), lo = hi < 0 ? -1 : unhex(s[2]);
         if (hi < 0 || lo < 0) return false;
         char c = (char)(hi * 16 + lo);
         if (!c) return false;
         out[k++] = c;
         s += 2;
      } else {
         out[k++] = *s;
      }
   }
   out[k] = 0;
   return true;
}

// The names Windows keeps for devices, whatever the extension: AUX.html opens
// the AUX device, not a file. Refused everywhere, so the rule is the same on
// every platform.
static bool reserved_name(const char *seg, size_t n) {
   static const char *names[] = {"con", "prn", "aux", "nul", "com", "lpt"};
   size_t base = 0;
   while (base < n && seg[base] != '.') base++;
   for (size_t i = 0; i < sizeof names / sizeof *names; i++) {
      if (base == 3 && ieq_n(seg, names[i], 3) && i < 4) return true;
      if (base == 4 && i >= 4 && ieq_n(seg, names[i], 3) && seg[3] >= '0' && seg[3] <= '9')
         return true;
   }
   return false;
}

// The allow-list for a decoded path, applied to what was asked for and again to
// what it turned out to be once links were followed. Every segment must be a
// plain name: nothing hidden (".git", ".env"), nothing that climbs (".."),
// nothing Windows would quietly reinterpret (a trailing dot or space, a ':'
// for a data stream, a backslash, a device name).
static bool plain_path(const char *p) {
   if (p[0] != '/') return false;
   for (const unsigned char *c = (const unsigned char *)p; *c; c++)
      if (*c < 0x20 || *c == 0x7f || strchr("\\:%*?\"<>|", *c)) return false;
   const char *seg = p + 1;
   for (;;) {
      const char *end = strchr(seg, '/');
      size_t      n = end ? (size_t)(end - seg) : strlen(seg);
      if (n == 0) {
         if (end) return false;  // "//" in the middle
         return true;            // a trailing '/'
      }
      if (seg[0] == '.' || seg[n - 1] == '.' || seg[n - 1] == ' ') return false;
      if (reserved_name(seg, n)) return false;
      if (!end) return true;
      seg = end + 1;
   }
}

static bool read_file(const char *path, Buf *b) {
   FILE *f = file_open(path, "rb");
   if (!f) return false;
   char   chunk[16384];
   size_t n;
   bool   okay = true;
   while ((n = fread(chunk, 1, sizeof chunk, f)) > 0) {
      if (b->len + n > MAX_FILE) {
         okay = false;
         break;
      }
      buf_add(b, chunk, n);
   }
   fclose(f);
   if (!b->s) buf_add(b, "", 0);
   return okay;
}

static void route_static(Reply *r, const char *head, const char *raw_path) {
   char path[MAX_URL_PATH + 32];
   if (!site_root) {
      reply_error(r, 404, "Not Found", "No such path.");
      return;
   }
   if (strlen(raw_path) > MAX_URL_PATH || !url_decode(raw_path, path, MAX_URL_PATH + 1) ||
       !plain_path(path)) {
      reply_error(r, 403, "Forbidden", "That path is not served.");
      return;
   }
   size_t plen = strlen(path);
   if (path[plen - 1] == '/') {
      memcpy(path + plen, "index.html", 11);
      plen += 10;
   }
   const char *slash = strrchr(path, '/');
   const char *type = type_of(slash + 1);
   if (!type) {
      // A folder named without its slash: send the browser to the slash, so
      // the page's relative links resolve inside the folder, not beside it.
      char *dir = xmalloc(strlen(site_root) + plen + 16);
      sprintf(dir, "%s%s/index.html", site_root, path);
      bool folder = is_file(dir);
      free(dir);
      if (folder) {
         reply(r, 302, "Found", "text/plain; charset=utf-8", "", 0);
         snprintf(r->extra, sizeof r->extra, "location: %s/\r\n", path);
         return;
      }
      reply_error(r, 404, "Not Found", "That kind of file is not served.");
      return;
   }

   char *want = xmalloc(strlen(site_root) + plen + 1);
   sprintf(want, "%s%s", site_root, path);
   char *real = path_real(want);
   free(want);
   // Where it really is, after every link: still inside the site, still a
   // plain path, still a kind of file that is served.
   bool okay = real && path_inside(site_root, real) && strlen(real) > strlen(site_root) &&
               plain_path(real + strlen(site_root)) && type_of(real) && is_file(real);
   if (!okay) {
      free(real);
      reply_error(r, 404, "Not Found", "No such file.");
      return;
   }

   // Exactly two files carry a token, each its own marker, and nothing else is
   // ever rewritten.
   const char *mark = NULL;
   if (!strcmp(path, "/soupjam/index.html")) mark = "__SOUPJAM_HELPER_TOKEN__";
   if (!strcmp(path, "/pluginhost/page.js")) mark = "__PLUGINHOST_TOKEN__";
   if (mark && !may_hold_token(head)) {
      free(real);
      reply_error(r, 403, "Forbidden", "This file is only served to its own page.");
      return;
   }

   Buf b = {0};
   bool whole = read_file(real, &b);
   free(real);
   if (!whole) {
      free(b.s);
      reply_error(r, 413, "Payload Too Large", "That file is too large to serve.");
      return;
   }
   if (mark) replace_all(&b, mark, token);
   // The public page asks the browser to upgrade http requests to https. Served
   // from 127.0.0.1 over plain http, that would send its own calls to an https
   // port nobody listens on, so the local copy leaves the directive out.
   if (!strcmp(path, "/soupjam/index.html")) replace_all(&b, "; upgrade-insecure-requests", "");
   reply_take(r, 200, "OK", type, b.s, b.len);
   // An SVG opened on its own is a document that can run script in this
   // origin. As a picture in a page it is unaffected by this.
   if (ends_with(path, ".svg"))
      snprintf(r->extra, sizeof r->extra, "content-security-policy: sandbox\r\n");
}

// ------------------------------------------------------------------- the routes

static void route_plugins(Reply *r) {
   Buf b = {0};
   buf_fmt(&b, "{\"ok\":true,\"count\":%d,\"plugins\":[", nfound);
   for (int i = 0; i < nfound; i++) {
      if (i) buf_str(&b, ",");
      buf_str(&b, "{\"id\":");
      buf_json(&b, found[i].id);
      buf_str(&b, ",\"format\":");
      buf_json(&b, found[i].be->name);
      buf_str(&b, ",\"name\":");
      buf_json(&b, found[i].name);
      buf_str(&b, ",\"vendor\":");
      buf_json(&b, found[i].vendor);
      buf_str(&b, ",\"version\":");
      buf_json(&b, found[i].version);
      buf_str(&b, ",\"description\":");
      buf_json(&b, found[i].descr);
      buf_str(&b, ",\"features\":");
      buf_json(&b, found[i].features);
      buf_str(&b, ",\"path\":");
      buf_json(&b, found[i].bundle);
      buf_str(&b, "}");
   }
   buf_str(&b, "],\"failed\":[");
   for (int i = 0, n = 0; i < nbundles; i++) {
      const char *t = bundles[i].text;
      if (!t || strchr(t, '\t')) continue;
      char why[300];
      size_t len = t[0] == '!' ? strcspn(t + 1, "\n") : 0;
      if (len >= sizeof why) len = sizeof why - 1;
      if (len) memcpy(why, t + 1, len);
      why[len] = 0;
      buf_str(&b, n++ ? ",{\"path\":" : "{\"path\":");
      buf_json(&b, bundles[i].path);
      buf_str(&b, ",\"why\":");
      buf_json(&b, len ? why : "there is no plug-in in it");
      buf_str(&b, "}");
   }
   buf_str(&b, "],\"folders\":[");
   for (int i = 0; i < nlooked; i++) {
      if (i) buf_str(&b, ",");
      buf_json(&b, looked[i]);
   }
   buf_fmt(&b, "],\"vst2\":%d}", vst2_n);
   reply_json(r, &b);
}

static void route_params(Reply *r, const char *id, int rate, bool fresh) {
   // fresh: the values it starts with, not what an earlier render left behind.
   if (fresh) unload_current();
   const char *err = load(id, rate > 0 ? rate : 48000);
   if (err) {
      reply_error(r, 400, "Bad Request", err);
      return;
   }
   const Backend *be = cur_be;
   Buf            b = {0};
   buf_fmt(&b, "{\"ok\":true,\"format\":\"%s\",\"inputChannels\":%u,\"outputChannels\":%u,"
               "\"latency\":%u,\"params\":[",
           be->name, be->in_channels(), be->out_channels(), be->latency());
   uint32_t n = be->param_count();
   int      written = 0;
   for (uint32_t i = 0; i < n; i++) {
      ParamInfo p;
      if (!be->param_at(i, &p)) continue;
      if (written++) buf_str(&b, ",");
      buf_fmt(&b, "{\"id\":%u,", (unsigned)p.id);
      buf_str(&b, "\"name\":");
      buf_json(&b, p.name);
      buf_str(&b, ",\"module\":");
      buf_json(&b, p.module);
      // Not finite is not representable in JSON, and a plugin is allowed to be
      // wrong about this; clamping keeps the page from getting a NaN literal.
      buf_fmt(&b, ",\"min\":%.17g,\"max\":%.17g,\"default\":%.17g,\"value\":%.17g",
              isfinite(p.min) ? p.min : 0.0, isfinite(p.max) ? p.max : 1.0,
              isfinite(p.def) ? p.def : 0.0, isfinite(p.value) ? p.value : 0.0);
      buf_fmt(&b, ",\"stepped\":%s", p.stepped ? "true" : "false");
      buf_fmt(&b, ",\"enum\":%s", p.is_enum ? "true" : "false");
      buf_fmt(&b, ",\"readonly\":%s", p.readonly ? "true" : "false");
      buf_fmt(&b, ",\"bypass\":%s", p.bypass ? "true" : "false");
      buf_str(&b, ",\"text\":");
      buf_json(&b, p.text);
      buf_str(&b, "}");
   }
   buf_str(&b, "]}");
   reply_json(r, &b);
}

// The render request, laid out so there is no JSON parser in this program at
// all. Everything is little-endian, which every machine this runs on is.
//
//   u32 'LPH1'  u32 rate  u32 channels  u32 frames
//   u32 nparams u32 nnotes u32 idLen
//   idLen bytes of plugin id, then 0-3 zero bytes to the next multiple of 4
//   nparams * { u32 id, f64 value }
//   nnotes  * { u32 start, u32 length, i16 key, i16 channel, f64 velocity }
//   channels*frames f32, planar
//
// The padding is not decoration. Every record after it is 4 or 8 bytes wide and
// the audio is read as floats, so an id of 22 characters would otherwise leave
// the whole tail on an odd boundary: undefined behaviour here, and a hard throw
// in the browser, where a Float32Array refuses a byte offset it cannot align.
#define MAGIC 0x3148504Cu  // 'LPH1' little-endian

static uint32_t rd32(const unsigned char *p) {
   return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static double rdf64(const unsigned char *p) {
   double d;
   memcpy(&d, p, 8);
   return d;
}
static int16_t rd16(const unsigned char *p) {
   uint16_t v = (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8));
   return (int16_t)v;
}

static void route_render(Reply *r, const unsigned char *body, size_t len) {
   if (len < 28 || rd32(body) != MAGIC) {
      reply_error(r, 400, "Bad Request", "That is not a render request.");
      return;
   }
   Req      rq = {0};
   uint32_t rate = rd32(body + 4), channels = rd32(body + 8), frames = rd32(body + 12);
   uint32_t nparams = rd32(body + 16), nnotes = rd32(body + 20), idlen = rd32(body + 24);
   size_t   at = 28;

   if (rate < 8000 || rate > 384000) {
      reply_error(r, 400, "Bad Request", "That sample rate is out of range.");
      return;
   }
   if (frames > MAX_FRAMES) {
      reply_error(r, 413, "Payload Too Large",
                   "That is more audio than this will render in one go. Select a shorter "
                   "region and render that.");
      return;
   }
   if (channels > 32 || nparams > 100000 || nnotes > 100000 || idlen > 1024) {
      reply_error(r, 400, "Bad Request", "That render request is malformed.");
      return;
   }
   // Every length is checked against what actually arrived before anything is
   // read through it: these numbers come off a socket, not from a friend.
   size_t idpad = ((size_t)idlen + 3u) & ~(size_t)3u;
   size_t need = at + idpad + (size_t)nparams * 12 + (size_t)nnotes * 20 +
                 (size_t)channels * frames * 4;
   if (len < need) {
      reply_error(r, 400, "Bad Request", "That render request is shorter than it claims.");
      return;
   }
   char *id = xmalloc(idlen + 1);
   memcpy(id, body + at, idlen);
   id[idlen] = 0;
   at += idpad;

   rq.id = id;
   rq.rate = rate;
   rq.channels = channels;
   rq.frames = frames;
   rq.nparams = nparams;
   rq.nnotes = nnotes;
   rq.params = nparams ? xmalloc(nparams * sizeof *rq.params) : NULL;
   rq.notes = nnotes ? xmalloc(nnotes * sizeof *rq.notes) : NULL;
   for (uint32_t i = 0; i < nparams; i++) {
      rq.params[i].id = rd32(body + at);
      rq.params[i].value = rdf64(body + at + 4);
      at += 12;
   }
   for (uint32_t i = 0; i < nnotes; i++) {
      rq.notes[i].start = rd32(body + at);
      rq.notes[i].length = rd32(body + at + 4);
      rq.notes[i].key = rd16(body + at + 8);
      rq.notes[i].channel = rd16(body + at + 10);
      rq.notes[i].velocity = rdf64(body + at + 12);
      if (rq.notes[i].start > frames) rq.notes[i].start = frames;
      if (rq.notes[i].length > frames) rq.notes[i].length = frames;
      at += 20;
   }
   rq.in = (channels && frames) ? (const float *)(body + at) : NULL;

   // A caller that keeps a tempo adds it after everything else, as one f64.
   double bpm = len >= need + 8 ? rdf64(body + need) : 0;
   song_bpm = bpm >= 10 && bpm <= 1000 ? bpm : 0;

   Res         res = {0};
   const char *err = render(&rq, &res);

   free(id);
   free(rq.params);
   free(rq.notes);

   if (err) {
      reply_error(r, 400, "Bad Request", err);
      free(res.data);
      return;
   }
   //   u32 'LPH1'  u32 channels  u32 frames  u32 status  then f32 planar
   size_t         audio = (size_t)res.channels * res.frames * 4;
   unsigned char *out = xmalloc(16 + audio);
   uint32_t       head[4] = {MAGIC, res.channels, res.frames, (uint32_t)res.status};
   memcpy(out, head, 16);
   if (audio) memcpy(out + 16, res.data, audio);
   reply_take(r, 200, "OK", "application/octet-stream", out, 16 + audio);
   free(res.data);
}

static void route_page(Reply *r, const char *head) {
   Buf b = {0};
   if (!page_path || !read_file(page_path, &b)) {
      free(b.s);
      const char *msg = "pluginhost is running, but page.html was not found next to it.";
      reply(r, 500, "Internal Server Error", "text/plain; charset=utf-8", msg, strlen(msg));
      return;
   }
   if (!may_hold_token(head)) {
      free(b.s);
      reply_error(r, 403, "Forbidden", "This page is only served to its own address.");
      return;
   }
   // The page is handed the token rather than asked to find it, which is what
   // keeps it out of the URL bar, out of the history and out of a referer.
   replace_all(&b, "__PLUGINHOST_TOKEN__", token);
   reply_take(r, 200, "OK", "text/html; charset=utf-8", b.s, b.len);
}

static void route_health(Reply *r) {
   Buf b = {0};
   int clap_n = 0, vst3_n = 0;
   for (int i = 0; i < nfound; i++)
      if (found[i].be == &clap_backend) clap_n++; else vst3_n++;
   buf_fmt(&b,
           "{\"ok\":true,\"name\":\"pluginhost\",\"version\":2,\"platform\":\"%s\","
           "\"plugins\":%d,\"clap\":%d,\"vst3\":%d,\"control\":%s,\"canallow\":true,\"site\":%s}",
           PH_PLATFORM, nfound, clap_n, vst3_n, control_ready() ? "true" : "false",
           site_root ? "true" : "false");
   reply_json(r, &b);
}

// -------------------------------------------------------- the plugin thread
//
// Both formats have rules about which thread may call what, and the simplest
// way never to break them is for every plugin call, from the scan on, to happen
// on one thread. That is the main thread: it scans, then waits here for jobs.
// Everything else — files, health, remote control — runs on its own short-lived
// thread, so a ten-second render never makes the mouse or the page wait.

enum { JOB_PARAMS, JOB_RENDER };

typedef struct Job {
   int                  kind;
   const char          *id;
   int                  rate;
   bool                 fresh;
   const unsigned char *body;
   size_t               len;
   Reply               *reply;
   bool                 done;
   struct Job          *next;
} Job;

// A few renders may wait their turn; past that, say so rather than tie up
// connection threads that health checks and remote input need.
#define MAX_PLUGIN_JOBS 8

// Renders being received, queued or run. Each holds its whole body in memory.
#define MAX_RENDERS_IN_FLIGHT 4

static Mutex jobs_mu;
static Cond  jobs_ready, jobs_done;
static Job  *jobs_head = NULL, *jobs_tail = NULL;
static int   jobs_waiting = 0;
static int   renders_in_flight = 0;

static bool on_plugin_thread(Job *j) {
   mutex_lock(&jobs_mu);
   if (jobs_waiting >= MAX_PLUGIN_JOBS) {
      mutex_unlock(&jobs_mu);
      return false;
   }
   jobs_waiting++;
   j->done = false;
   j->next = NULL;
   if (jobs_tail)
      jobs_tail->next = j;
   else
      jobs_head = j;
   jobs_tail = j;
   cond_broadcast(&jobs_ready);
   while (!j->done) cond_wait(&jobs_done, &jobs_mu);
   jobs_waiting--;
   mutex_unlock(&jobs_mu);
   return true;
}

static void plugin_thread(void) {
   for (;;) {
      mutex_lock(&jobs_mu);
      while (!jobs_head) cond_wait(&jobs_ready, &jobs_mu);
      Job *j = jobs_head;
      jobs_head = j->next;
      if (!jobs_head) jobs_tail = NULL;
      mutex_unlock(&jobs_mu);

      if (j->kind == JOB_PARAMS)
         route_params(j->reply, j->id, j->rate, j->fresh);
      else
         route_render(j->reply, j->body, j->len);

      mutex_lock(&jobs_mu);
      j->done = true;
      cond_broadcast(&jobs_done);
      mutex_unlock(&jobs_mu);
   }
}

static void plugin_job(Reply *r, Job *j) {
   j->reply = r;
   if (!on_plugin_thread(j))
      reply_error(r, 503, "Service Unavailable",
                  "The plugin is busy with other renders. Try again in a moment.");
}

// --------------------------------------------------------------- one request

// A slow or silent client must not hold a thread for ever: every recv has a
// timeout, and the head as a whole has a deadline too, so dripping a byte at a
// time does not get round the per-call timeout.
#define RECV_TIMEOUT_MS 10000
#define SEND_TIMEOUT_MS 30000
#define HEAD_DEADLINE_MS 10000
#define BODY_DEADLINE_MS 120000
#define MAX_INPUT_BODY (64u * 12u)

typedef struct {
   sock_t fd;
   char   head[16384];
   size_t hlen, head_len;
} Conn;

// The body, part of which may already have arrived with the head.
static unsigned char *read_body(Conn *c, size_t clen) {
   unsigned char *body = malloc(clen ? clen : 1);
   if (!body) return NULL;
   size_t have = c->hlen - c->head_len;
   if (have > clen) have = clen;
   memcpy(body, c->head + c->head_len, have);
   uint64_t until = now_ms() + BODY_DEADLINE_MS;
   while (have < clen) {
      long n = sock_recv(c->fd, body + have, clen - have);
      if (n <= 0 || now_ms() > until) {
         free(body);
         return NULL;
      }
      have += (size_t)n;
   }
   return body;
}

static size_t content_length(const char *head) {
   char lbuf[64];
   if (!hdr_get(head, "content-length", lbuf, sizeof lbuf)) return 0;
   for (const char *p = lbuf; *p; p++)
      if (*p < '0' || *p > '9') return (size_t)-1;
   return lbuf[0] ? (size_t)strtoull(lbuf, NULL, 10) : (size_t)-1;
}

static void route_control(Reply *r, Conn *c, const char *method, const char *path,
                          const char *query) {
   if (!strcmp(path, "/api/control/allow")) {
      // The page can only ask. The person at this computer answers, in a
      // window that belongs to this program.
      if (strcmp(method, "POST")) {
         reply_error(r, 405, "Method Not Allowed", "POST here.");
         return;
      }
      int code = control_ask_owner();
      if (code == 200) {
         Buf b = {0};
         buf_str(&b, "{\"ok\":true,\"control\":true}");
         reply_json(r, &b);
      } else if (code == 403) {
         reply_error(r, 403, "Forbidden", "The answer on this computer was no.");
      } else if (code == 409) {
         reply_error(r, 409, "Conflict", "The question is already on the screen.");
      } else {
         Buf m = {0};
         buf_fmt(&m, "Remote control is not available on this computer: %s", control_why());
         reply_error(r, 503, "Service Unavailable", m.s);
         free(m.s);
      }
      return;
   }
   if (!control_allowed()) {
      reply_error(r, 403, "Forbidden", "Remote control is off. Start the helper with --allow-control.");
      return;
   }
   if (!control_ready()) {
      Buf m = {0};
      buf_fmt(&m, "Remote control is not available on this computer: %s", control_why());
      reply_error(r, 503, "Service Unavailable", m.s);
      free(m.s);
      return;
   }
   bool get = !strcmp(method, "GET"), post = !strcmp(method, "POST");
   Buf  b = {0};
   if (!strcmp(path, "/api/control/screens") || !strcmp(path, "/api/control/keys")) {
      if (!get) {
         reply_error(r, 405, "Method Not Allowed", "Use GET here.");
         return;
      }
      if (path[13] == 's')
         control_screens_json(&b);
      else
         control_keys_json(&b);
      reply_json(r, &b);
      return;
   }
   if (!strcmp(path, "/api/control/arm") || !strcmp(path, "/api/control/disarm") ||
       !strcmp(path, "/api/input")) {
      if (!post) {
         reply_error(r, 405, "Method Not Allowed", "POST here.");
         return;
      }
   } else {
      reply_error(r, 404, "Not Found", "No such path.");
      return;
   }

   bool armed = false, paused = false;
   if (!strcmp(path, "/api/control/arm")) {
      char sv[16] = "0", kv[8] = "0";
      query_get(query, "screen", sv, sizeof sv);
      query_get(query, "keys", kv, sizeof kv);
      char *end = NULL;
      long  screen = strtol(sv, &end, 10);
      if (!sv[0] || *end || screen < 0 || screen >= MAX_SCREENS ||
          (strcmp(kv, "0") && strcmp(kv, "1"))) {
         reply_error(r, 400, "Bad Request", "Arm takes screen=N and keys=0 or keys=1.");
         return;
      }
      if (control_arm((int)screen, kv[0] == '1', &armed, &paused) < 0) {
         reply_error(r, 400, "Bad Request", "There is no monitor with that index.");
         return;
      }
   } else if (!strcmp(path, "/api/control/disarm")) {
      control_disarm(&paused);
   } else {
      size_t clen = content_length(c->head);
      if (clen > MAX_INPUT_BODY) {
         reply_error(r, 413, "Payload Too Large", "At most 64 input records at a time.");
         return;
      }
      unsigned char *body = read_body(c, clen);
      if (!body) {
         reply_error(r, 400, "Bad Request", "The input body did not arrive.");
         return;
      }
      int applied = 0;
      int code = control_input(body, clen, &applied, &paused);
      free(body);
      if (code == 400) {
         reply_error(r, 400, "Bad Request", "Those input records are malformed.");
         return;
      }
      if (code == 409) {
         reply_error(r, 409, "Conflict", "Remote control is not armed.");
         return;
      }
      buf_fmt(&b, "{\"ok\":true,\"paused\":%s,\"applied\":%d}", paused ? "true" : "false", applied);
      reply_json(r, &b);
      return;
   }
   buf_fmt(&b, "{\"ok\":true,\"armed\":%s,\"paused\":%s}", armed ? "true" : "false",
           paused ? "true" : "false");
   reply_json(r, &b);
}

// ---------------------------------------------------------------- live pictures

#define MAX_STREAMS 4
#define FRAME_MS 33

static Mutex workers_mu;
static int   streams = 0;   // under workers_mu

// Picture after picture until the page hangs up: "SVF1", width, height and a
// time in ms (four little-endian 32-bit numbers), then width * height RGBA
// pixels. 0 x 0 only says that this is still alive.
static void stream_video(Reply *r, Conn *c, const char *id, uint32_t max_w) {
   mutex_lock(&workers_mu);
   bool room = streams < MAX_STREAMS;
   if (room) streams++;
   mutex_unlock(&workers_mu);
   if (!room) {
      reply_error(r, 503, "Service Unavailable", "Too many pictures at once.");
      return;
   }
   char   why[160];
   Video *v = video_open(id, why, sizeof why);
   if (!v) {
      reply_error(r, 404, "Not Found", why);
   } else {
      char h[1024];
      int  hn = snprintf(h, sizeof h,
                         "HTTP/1.1 200 OK\r\ncontent-type: application/octet-stream\r\n"
                         "cache-control: no-store\r\nconnection: close\r\n"
                         "x-content-type-options: nosniff\r\n"
                         "cross-origin-resource-policy: same-origin\r\n%s\r\n", r->extra);
      Picture  p = {0};
      uint64_t start = now_ms(), last = 0;
      bool     up = hn > 0 && hn < (int)sizeof h && send_all(c->fd, h, (size_t)hn);
      while (up) {
         uint64_t t = now_ms();
         int      got = video_next(v, &p, max_w);
         if (got < 0) break;
         if (got || t - last > 1000) {
            uint32_t n[4] = {0x31465653u, got ? p.w : 0, got ? p.h : 0, (uint32_t)(t - start)};
            up = send_all(c->fd, n, sizeof n) &&
                 (!got || send_all(c->fd, p.px, (size_t)p.w * p.h * 4));
            last = t;
         }
         uint64_t took = now_ms() - t;
         if (took < FRAME_MS) sleep_ms((unsigned)(FRAME_MS - took));
      }
      free(p.px);
      video_close(v);
   }
   mutex_lock(&workers_mu);
   streams--;
   mutex_unlock(&workers_mu);
}

static void route_video(Reply *r, Conn *c, const char *method, const char *path, const char *query) {
   if (strcmp(method, "GET")) {
      reply_error(r, 405, "Method Not Allowed", "Use GET here.");
      return;
   }
   if (!strcmp(path, "/api/video")) {
      Buf b = {0};
      video_list_json(&b);
      reply_json(r, &b);
      return;
   }
   char id[1024] = {0}, w[16] = "1280";
   query_get(query, "id", id, sizeof id);
   query_get(query, "w", w, sizeof w);
   int max_w = atoi(w);
   if (!id[0] || max_w < 64 || max_w > 1920) {
      reply_error(r, 400, "Bad Request", "Which picture, and how wide (64 to 1920)?");
      return;
   }
   stream_video(r, c, id, (uint32_t)max_w);
}

static void route(Reply *r, Conn *c) {
   char *split = NULL;
   uint64_t until = now_ms() + HEAD_DEADLINE_MS;
   while (c->hlen < sizeof c->head - 1) {
      long n = sock_recv(c->fd, c->head + c->hlen, sizeof c->head - 1 - c->hlen);
      if (n <= 0 || now_ms() > until) return;  // nothing to answer
      c->hlen += (size_t)n;
      c->head[c->hlen] = 0;
      if ((split = strstr(c->head, "\r\n\r\n"))) break;
   }
   if (!split) {
      reply_error(r, 431, "Request Header Fields Too Large", "Those headers are too long.");
      return;
   }
   c->head_len = (size_t)(split - c->head) + 4;
   const char *head = c->head;

   char method[16] = {0}, target[2048] = {0};
   if (sscanf(head, "%15s %2047s", method, target) != 2) {
      reply_error(r, 400, "Bad Request", "Unparseable request line.");
      return;
   }

   // DNS rebinding: a site can point its own name at 127.0.0.1, and then its
   // page is "same origin" with this server as far as the browser knows, and
   // sends no Origin on a GET. It cannot change the Host header, though, which
   // still names that site. So anything not addressed to 127.0.0.1 or
   // localhost on our port is refused before it can read a page with a token.
   char hbuf[256], h1[64], h2[64];
   snprintf(h1, sizeof h1, "127.0.0.1:%d", port);
   snprintf(h2, sizeof h2, "localhost:%d", port);
   if (!hdr_get(head, "host", hbuf, sizeof hbuf) ||
       (strcmp(hbuf, h1) && strcmp(hbuf, h2) &&
        !(port == 80 && (!strcmp(hbuf, "127.0.0.1") || !strcmp(hbuf, "localhost"))))) {
      reply_error(r, 403, "Forbidden", "This answers 127.0.0.1 and localhost only.");
      return;
   }

   // A page somewhere else must not be able to drive a program that loads native
   // code. Same-origin requests send either no Origin or ours; anything else is
   // another site using this browser, and gets nothing. The token is the real
   // lock — this is the bolt that makes guessing it unnecessary to defend.
   // The one other origin is the SoupJam website, with a key of its own.
   char obuf[512];
   bool from_site = false;
   if (hdr_get(head, "origin", obuf, sizeof obuf)) {
      char a[128], b[128];
      snprintf(a, sizeof a, "http://127.0.0.1:%d", port);
      snprintf(b, sizeof b, "http://localhost:%d", port);
      from_site = !strcmp(obuf, SITE_ORIGIN) && !strncmp(target, "/api/", 5);
      if (!from_site && strcmp(obuf, a) && strcmp(obuf, b)) {
         reply_error(r, 403, "Forbidden", "This answers its own page only.");
         return;
      }
   }

   if (from_site) {
      bool ask = !strcmp(method, "OPTIONS");
      snprintf(r->extra, sizeof r->extra,
               "access-control-allow-origin: " SITE_ORIGIN "\r\nvary: origin\r\n%s",
               ask ? "access-control-allow-methods: GET, POST\r\n"
                     "access-control-allow-headers: x-pluginhost-token, content-type\r\n"
                     "access-control-allow-private-network: true\r\n"
                     "access-control-allow-local-network: true\r\n"
                     "access-control-max-age: 600\r\n"
                   : "");
      if (ask) {
         reply(r, 204, "No Content", "text/plain", "", 0);
         return;
      }
   }

   char *q = strchr(target, '?');
   char  path[1024];
   snprintf(path, sizeof path, "%.*s", q ? (int)(q - target) : (int)strlen(target), target);
   const char *query = q ? q + 1 : "";

   // The token travels in a header on the API calls, so it never reaches the URL
   // bar or a log. Pages and files are the things served without it.
   char tbuf[160];
   bool authed = hdr_get(head, "x-pluginhost-token", tbuf, sizeof tbuf) &&
                 (from_site ? site_key_ok(tbuf) : same_secret(tbuf, token));

   if (!strcmp(path, "/") || !strcmp(path, "/index.html")) {
      if (strcmp(method, "GET")) {
         reply_error(r, 405, "Method Not Allowed", "GET pages.");
         return;
      }
      route_page(r, head);
      return;
   }
   if (strncmp(path, "/api/", 5)) {
      if (strcmp(method, "GET")) {
         reply_error(r, 405, "Method Not Allowed", "GET files.");
         return;
      }
      route_static(r, head, path);
      return;
   }
   if (from_site && !strcmp(path, "/api/hello")) {
      // "Is a helper here, and does it know me?" Nothing about the computer.
      Buf b = {0};
      buf_fmt(&b, "{\"soupjam\":true,\"connected\":%s}", authed ? "true" : "false");
      reply_json(r, &b);
      return;
   }
   if (from_site && !strcmp(path, "/api/connect")) {
      if (strcmp(method, "POST")) reply_error(r, 405, "Method Not Allowed", "POST here.");
      else route_connect(r);
      return;
   }
   if (!authed) {
      reply_error(r, 401, "Unauthorized",
                  "Wrong or missing token. Open the address pluginhost printed.");
      return;
   }

   if (!strcmp(path, "/api/disconnect")) {
      if (strcmp(method, "POST")) {
         reply_error(r, 405, "Method Not Allowed", "POST here.");
         return;
      }
      mutex_lock(&site_mu);
      site_key[0] = 0;
      site_key_save();
      mutex_unlock(&site_mu);
      bool paused;
      control_disarm(&paused);
      Buf b = {0};
      buf_str(&b, "{\"ok\":true}");
      reply_json(r, &b);
      return;
   }
   if (!strcmp(path, "/api/health")) {
      route_health(r);
      return;
   }
   if (!strcmp(path, "/api/plugins")) {
      // The scan finished before the server started and nothing changes it,
      // so this reads it from here without asking the plugin thread.
      route_plugins(r);
      return;
   }
   if (!strncmp(path, "/api/control/", 13) || !strcmp(path, "/api/input")) {
      route_control(r, c, method, path, query);
      return;
   }
   if (!strcmp(path, "/api/video") || !strcmp(path, "/api/video/stream")) {
      route_video(r, c, method, path, query);
      return;
   }
   if (!strcmp(path, "/api/params")) {
      char id[1024] = {0}, rv[32] = {0}, fv[8] = {0};
      int  rate = 48000;
      query_get(query, "id", id, sizeof id);
      if (query_get(query, "rate", rv, sizeof rv)) rate = atoi(rv);
      if (!id[0]) {
         reply_error(r, 400, "Bad Request", "Which plugin?");
         return;
      }
      bool fresh = query_get(query, "fresh", fv, sizeof fv) && fv[0] == '1';
      Job  j = {.kind = JOB_PARAMS, .id = id, .rate = rate, .fresh = fresh};
      plugin_job(r, &j);
      return;
   }
   if (!strcmp(path, "/api/render")) {
      if (strcmp(method, "POST")) {
         reply_error(r, 405, "Method Not Allowed", "POST a render request here.");
         return;
      }
      size_t clen = content_length(head);
      if (!clen || clen > MAX_BODY) {
         reply_error(r, 413, "Payload Too Large", "That body is missing or too large.");
         return;
      }
      // Each render body can be hundreds of megabytes, and it is read before
      // it reaches the queue, so the number in flight is capped here as well.
      mutex_lock(&jobs_mu);
      bool room = renders_in_flight < MAX_RENDERS_IN_FLIGHT;
      if (room) renders_in_flight++;
      mutex_unlock(&jobs_mu);
      if (!room) {
         reply_error(r, 503, "Service Unavailable",
                     "The plugin is busy with other renders. Try again in a moment.");
         return;
      }
      unsigned char *body = read_body(c, clen);
      if (!body) {
         reply_error(r, 400, "Bad Request", "The render request did not arrive in full.");
      } else {
         Job j = {.kind = JOB_RENDER, .body = body, .len = clen};
         plugin_job(r, &j);
         free(body);
      }
      mutex_lock(&jobs_mu);
      renders_in_flight--;
      mutex_unlock(&jobs_mu);
      return;
   }
   reply_error(r, 404, "Not Found", "No such path.");
}

// ------------------------------------------------------- connection threads

#define MAX_WORKERS 32

static int workers = 0;

static void worker(void *arg) {
   Conn *c = arg;
   sock_timeouts(c->fd, RECV_TIMEOUT_MS, SEND_TIMEOUT_MS);
   Reply r = {0};
   route(&r, c);
   if (r.code) reply_send(c->fd, &r);
   free(r.body);
   sock_close(c->fd);
   free(c);
   mutex_lock(&workers_mu);
   workers--;
   mutex_unlock(&workers_mu);
}

static void accept_loop(void *arg) {
   sock_t srv = *(sock_t *)arg;
   for (;;) {
      sock_t fd = net_accept(srv);
      if (fd == BAD_SOCK) {
         say("pluginhost: accept failed: %s", net_error());
         sleep_ms(200);
         continue;
      }
      // A burst (a page loading twenty files at once) waits a moment for a free
      // thread; only a flood that does not drain gets turned away.
      bool room = false;
      for (int wait = 0; !room && wait < 200; wait++) {
         mutex_lock(&workers_mu);
         room = workers < MAX_WORKERS;
         if (room) workers++;
         mutex_unlock(&workers_mu);
         if (!room) sleep_ms(10);
      }
      Conn *c = room ? malloc(sizeof *c) : NULL;
      if (c) {
         memset(c, 0, sizeof *c);
         c->fd = fd;
         if (thread_start(worker, c)) continue;
         free(c);
      }
      if (room) {
         mutex_lock(&workers_mu);
         workers--;
         mutex_unlock(&workers_mu);
      }
      // Too many at once. Say so briefly rather than queue without bound.
      sock_timeouts(fd, 1000, 1000);
      Reply r = {0};
      reply_error(&r, 503, "Service Unavailable", "Too many requests at once.");
      reply_send(fd, &r);
      sock_close(fd);
   }
}

// ------------------------------------------------------------------------ main

static char *parent_of(const char *p) {
   char *s = xstrdup(p);
   char *slash = strrchr(s, '/');
   if (slash && slash != s) *slash = 0;
   else if (slash) slash[1] = 0;
   else strcpy(s, ".");
   return s;
}

// The site is the folder that holds soupjam/index.html: the repository root,
// which is the parent of the folder this program sits in. The current folder
// and its parent are tried as well, for a binary run from somewhere else.
static char *default_site(const char *exe_dir) {
   char       *up = parent_of(exe_dir);
   const char *tries[] = {up, ".", ".."};
   char       *pick = NULL;
   for (int i = 0; i < 3 && !pick; i++) {
      char *probe = path_join(tries[i], "soupjam" PATH_SEP_S "index.html");
      if (is_file(probe)) pick = path_real(tries[i]);
      free(probe);
   }
   free(up);
   return pick;
}

static void on_quit(void) {
   // Whatever remote input is holding down, let go of it before the process
   // ends; a key left pressed by a program that is no longer there stays
   // pressed until someone works out why.
   control_shutdown();
}

// --with-parent: an app started this, and nothing should be left when it ends.
static void parent_watch(void *arg) {
   (void)arg;
   wait_for_parent();
   on_quit();
   quit_now(0);
}

// plugin-folders.txt, next to the starter: one more folder to look in per line.
#define MAX_FOLDERS 200
static int read_folders(const char *file, char **out, int n, int max) {
   char *all = slurp(file);
   if (!all) return n;
   char *p = all;
   if (!strncmp(p, "\xEF\xBB\xBF", 3)) p += 3;  // Notepad's mark
   while (*p && n < max) {
      char  *eol = p + strcspn(p, "\r\n");
      char   end = *eol;
      *eol = 0;
      while (*p == ' ' || *p == '\t' || *p == '"') p++;
      size_t k = strlen(p);
      while (k && (p[k - 1] == ' ' || p[k - 1] == '\t' || p[k - 1] == '"')) p[--k] = 0;
      if (k && *p != '#') out[n++] = xstrdup(p);
      p = end ? eol + 1 : eol;
   }
   free(all);
   return n;
}
static void add_folder(const char *file, const char *folder) {
   char *real = path_real(folder);
   if (!real || !is_dir(real)) {
      say("  not a folder: %s", folder);
      free(real);
      return;
   }
   char *have[MAX_FOLDERS];
   int   n = read_folders(file, have, 0, MAX_FOLDERS);
   bool  known = false;
   for (int i = 0; i < n; i++) {
      if (!strcmp(have[i], real)) known = true;
      free(have[i]);
   }
   FILE *f = known ? NULL : file_open(file, "ab");
   if (f) {
      fprintf(f, "%s\n", real);
      fclose(f);
   }
   if (known || f) say("pluginhost: also looking in %s", real);
   else say("  could not write %s", file);
   free(real);
}

// Is the program that holds this port another copy of this one? Its own page
// says so. Asked only after the port turned out to be taken.
static bool helper_at(int p) {
   sock_t s = net_connect_loopback(p);
   if (s == BAD_SOCK) return false;
   sock_timeouts(s, 3000, 3000);
   char req[128], got[8192];
   int  n = snprintf(req, sizeof req, "GET / HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nConnection: close\r\n\r\n", p);
   size_t have = 0;
   bool   yes = false;
   if (sock_send(s, req, (size_t)n) == n)
      while (!yes && have < sizeof got - 1) {
         long k = sock_recv(s, got + have, sizeof got - 1 - have);
         if (k <= 0) break;
         have += (size_t)k;
         got[have] = 0;
         yes = strstr(got, "<title>Plugin Host — LucidSoup</title>") != NULL;
      }
   sock_close(s);
   return yes;
}

// Take the port, or the next free one when another program has it. If a helper
// already runs there, *running is true and port is where it is.
static sock_t claim_port(bool *running) {
   int first = port;
   *running = false;
   for (;; port++) {
      sock_t s = net_listen_loopback(port);
      if (s != BAD_SOCK) {
         if (port != first) say("pluginhost: another program uses port %d, so this uses %d", first, port);
         return s;
      }
      if (helper_at(port)) {
         *running = true;
         return BAD_SOCK;
      }
      if (port_given || port >= first + 9 || port >= 65535) {
         say("Another program uses port %d, which this needs (%s).", first, net_error());
         port = first;
         return BAD_SOCK;
      }
   }
}

static int already_running(bool no_open, bool jam) {
   char url[128];
   snprintf(url, sizeof url, "http://127.0.0.1:%d/%s", port, jam ? "soupjam/" : "");
   printf("\n  %s is already running in another window, with the settings it was\n"
          "  started with. Open this:\n\n    %s\n\n"
          "  To start it again, close that other window first.\n\n",
          jam ? "SoupJam" : "This", url);
   fflush(stdout);
   if (!no_open) open_browser(url);
   return 0;
}

int main(int argc, char **argv) {
   compat_args(&argc, &argv);
   compat_console();

   char **extra = xmalloc(((size_t)argc + MAX_FOLDERS) * sizeof *extra);
   char  *folder = NULL;
   int    nextra = 0;
   int    no_open = 0;
   bool   usual = true, rescan = false, with_parent = false;

   if (argc == 4 && !strcmp(argv[1], "--probe")) return probe_main(argv[2], argv[3]);
   bool   allow_control = false;
   char  *site_arg = NULL;

   for (int i = 1; i < argc; i++) {
      if (!strcmp(argv[i], "--port") && i + 1 < argc)
         port = atoi(argv[++i]), port_given = true;
      else if (!strcmp(argv[i], "--page") && i + 1 < argc)
         page_path = xstrdup(argv[++i]);
      else if (!strcmp(argv[i], "--site") && i + 1 < argc)
         site_arg = argv[++i];
      else if (!strcmp(argv[i], "--scan") && i + 1 < argc)
         extra[nextra++] = argv[++i];
      else if (!strcmp(argv[i], "--add-folder") && i + 1 < argc)
         folder = argv[++i];
      else if (!strcmp(argv[i], "--only-scan"))
         usual = false;
      else if (!strcmp(argv[i], "--rescan"))
         rescan = true;
      else if (!strcmp(argv[i], "--allow-control"))
         allow_control = true;
      else if (!strcmp(argv[i], "--verbose") || !strcmp(argv[i], "-v"))
         verbose = 1;
      else if (!strcmp(argv[i], "--no-open"))
         no_open = 1;
      else if (!strcmp(argv[i], "--with-parent"))
         with_parent = true;
      else if (!strcmp(argv[i], "--token") && i + 1 < argc) {
         if (strlen(argv[i + 1]) >= sizeof token) {
            say("--token is longer than %zu characters", sizeof token - 1);
            return 1;
         }
         snprintf(token, sizeof token, "%s", argv[++i]);
      } else {
         printf("pluginhost — your CLAP and VST3 plugins, played in a browser\n\n"
                "  --port N          listen on 127.0.0.1:N (default 7777)\n"
                "  --scan PATH       also scan this folder, or load this one plugin\n"
                "  --add-folder DIR  look in DIR now and every time after this\n"
                "  --only-scan       leave out the usual plugin folders\n"
                "  --rescan          look at every plugin again, not only changed ones\n"
                "  --page FILE       serve this page.html at /\n"
                "  --site DIR        serve the files in DIR (default: the folder that\n"
                "                    holds soupjam/index.html, if one is found)\n"
                "  --allow-control   let a SoupJam collaborator you choose move this\n"
                "                    computer's mouse and type on it (without this, a\n"
                "                    window asks you the first time somebody wants to)\n"
                "  --token TOK       use this token instead of a fresh random one\n"
                "                    (or set PLUGINHOST_TOKEN, which other people on\n"
                "                    this computer cannot see)\n"
                "  --with-parent     end when the program that started this ends\n"
                "  --no-open         do not try to open a browser\n"
                "  -v, --verbose     log what each plugin says\n");
         return strcmp(argv[i], "--help") && strcmp(argv[i], "-h");
      }
   }
   if (port < 1 || port > 65535) {
      say("--port must be between 1 and 65535");
      return 1;
   }
   if (!token[0]) {
      char *t = env_get("PLUGINHOST_TOKEN");
      if (t && strlen(t) >= 32 && strlen(t) < sizeof token) snprintf(token, sizeof token, "%s", t);
      free(t);
   }
   if (!token[0]) gen_token();
   // Before any thread starts, so on POSIX every thread inherits the signal mask.
   compat_on_quit(on_quit);

   char *exe = exe_path(argv[0]);
   char *dir = parent_of(exe);
   self_path = exe;
   if (!page_path) {
      char *p = path_join(dir, "page.html");
      if (is_file(p)) page_path = p; else free(p);
      if (!page_path && is_file("page.html")) page_path = xstrdup("page.html");
      if (!page_path && is_file("pluginhost/page.html")) page_path = xstrdup("pluginhost/page.html");
   }
   if (site_arg) {
      site_root = path_real(site_arg);
      if (!site_root || !is_dir(site_root)) {
         say("--site %s: not a folder", site_arg);
         return 1;
      }
   } else {
      site_root = default_site(dir);
   }
   char *up = parent_of(dir);
   char *list = path_join(up, "plugin-folders.txt");
   free(up);
   if (folder) add_folder(list, folder);
   if (usual) nextra = read_folders(list, extra, nextra, nextra + MAX_FOLDERS);
   free(list);
   free(dir);

   if (!net_init()) {
      say("cannot start networking");
      return 1;
   }
   mutex_init(&jobs_mu);
   cond_init(&jobs_ready);
   cond_init(&jobs_done);
   mutex_init(&workers_mu);
   video_start();
   site_setup();
   control_setup(allow_control);

   if (with_parent) thread_start(parent_watch, NULL);

   bool jam = false, running;
   if (site_root) {
      char *probe = path_join(site_root, "soupjam" PATH_SEP_S "index.html");
      jam = is_file(probe);
      free(probe);
   }
   // Asked before the scan, which can take a minute, and let go again: a page
   // must not connect to a port that nobody answers yet.
   sock_t early = claim_port(&running);
   if (running) return already_running(no_open, jam);
   if (early == BAD_SOCK) return 1;
   sock_close(early);

   say("pluginhost: scanning for CLAP and VST3 plugins…");
   plugin_thread_init();
   scan_all(extra, nextra, usual, rescan);
   int clap_n = 0, vst3_n = 0;
   for (int i = 0; i < nfound; i++)
      if (found[i].be == &clap_backend) clap_n++; else vst3_n++;
   say("pluginhost: %d plugin%s found (%d CLAP, %d VST3)", nfound, nfound == 1 ? "" : "s",
       clap_n, vst3_n);
   for (int i = 0; i < nfound && verbose; i++)
      say("  [%s] %s — %s (%s)", found[i].be->name, found[i].name, found[i].vendor, found[i].id);
   if (site_root) say("pluginhost: serving the site in %s", site_root);

   // Loopback only, always. There is no flag to change this, because a program
   // that dlopens arbitrary native code has no business on a network.
   static sock_t srv;
   srv = claim_port(&running);
   if (running) return already_running(no_open, jam);
   if (srv == BAD_SOCK) return 1;

   if (allow_control) {
      if (control_ready())
         say("\npluginhost: WARNING: remote control is ON. A SoupJam collaborator you grant "
             "it to can move this computer's mouse and type on it. Close this window to "
             "stop it.");
      else
         say("\npluginhost: remote control was asked for but is not available: %s",
             control_why());
   }

   char url[128];
   snprintf(url, sizeof url, "http://127.0.0.1:%d/%s", port, jam ? "soupjam/" : "");
   printf("\n  Open this, and only this:\n\n    %s\n\n", url);
   if (jam) printf("  The plugin page is at http://127.0.0.1:%d/\n\n", port);
   printf("  Ctrl-C when you are done.\n\n");
   fflush(stdout);

   if (!thread_start(accept_loop, &srv)) {
      say("cannot start the server thread");
      return 1;
   }
   if (!no_open) open_browser(url);

   plugin_thread();
   unload_current();
   return 0;
}
