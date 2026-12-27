// A CLAP instrument that exists to be measured, not listened to.
//
// Each held note plays a sine at its standard pitch, A4 = 440 Hz at the sample
// rate the host gives, with an amplitude of velocity * 0.5. It starts on the
// exact frame of its note-on and stops on the exact frame of its note-off. So a
// test can check where notes land in a render, and what pitch comes out when
// the host plays the render back at a different rate (SoupJam's move to 432).

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <clap/clap.h>

#define VOICES 16

typedef struct {
   int32_t key;      // -1 when free
   double  phase, inc, amp;
} Voice;

typedef struct {
   clap_plugin_t plugin;
   double        rate;
   Voice         v[VOICES];
} Tone;

static uint32_t CLAP_ABI ap_count(const clap_plugin_t *p, bool is_input) { return is_input ? 0 : 1; }
static bool CLAP_ABI ap_get(const clap_plugin_t *p, uint32_t idx, bool is_input, clap_audio_port_info_t *info) {
   if (idx || is_input) return false;
   memset(info, 0, sizeof *info);
   info->id = 1;
   snprintf(info->name, sizeof info->name, "Out");
   info->flags = CLAP_AUDIO_PORT_IS_MAIN;
   info->channel_count = 2;
   info->port_type = CLAP_PORT_STEREO;
   info->in_place_pair = CLAP_INVALID_ID;
   return true;
}
static const clap_plugin_audio_ports_t ports_ext = {ap_count, ap_get};

static uint32_t CLAP_ABI np_count(const clap_plugin_t *p, bool is_input) { return is_input ? 1 : 0; }
static bool CLAP_ABI np_get(const clap_plugin_t *p, uint32_t idx, bool is_input, clap_note_port_info_t *info) {
   if (idx || !is_input) return false;
   memset(info, 0, sizeof *info);
   info->id = 0;
   info->supported_dialects = CLAP_NOTE_DIALECT_CLAP | CLAP_NOTE_DIALECT_MIDI;
   info->preferred_dialect = CLAP_NOTE_DIALECT_CLAP;
   snprintf(info->name, sizeof info->name, "Notes");
   return true;
}
static const clap_plugin_note_ports_t notes_ext = {np_count, np_get};

static bool CLAP_ABI pl_init(const clap_plugin_t *p) { return true; }
static void CLAP_ABI pl_destroy(const clap_plugin_t *p) { free(p->plugin_data); }
static void reset_voices(Tone *t) { for (int i = 0; i < VOICES; i++) t->v[i].key = -1; }
static bool CLAP_ABI pl_activate(const clap_plugin_t *p, double rate, uint32_t min, uint32_t max) {
   Tone *t = p->plugin_data;
   t->rate = rate;
   reset_voices(t);
   return true;
}
static void CLAP_ABI pl_deactivate(const clap_plugin_t *p) {}
static bool CLAP_ABI pl_start(const clap_plugin_t *p) { return true; }
static void CLAP_ABI pl_stop(const clap_plugin_t *p) {}
static void CLAP_ABI pl_reset(const clap_plugin_t *p) { reset_voices(p->plugin_data); }

static void note(Tone *t, const clap_event_note_t *e, bool on) {
   if (on) {
      for (int i = 0; i < VOICES; i++) if (t->v[i].key < 0) {
         t->v[i].key = e->key;
         t->v[i].phase = 0;
         t->v[i].inc = 2.0 * M_PI * 440.0 * pow(2.0, (e->key - 69) / 12.0) / t->rate;
         t->v[i].amp = e->velocity * 0.5;
         return;
      }
   } else {
      for (int i = 0; i < VOICES; i++) if (t->v[i].key == e->key) t->v[i].key = -1;
   }
}

static clap_process_status CLAP_ABI pl_process(const clap_plugin_t *p, const clap_process_t *pr) {
   Tone *t = p->plugin_data;
   if (!pr->audio_outputs_count || !pr->audio_outputs[0].data32) return CLAP_PROCESS_ERROR;
   uint32_t frames = pr->frames_count, nev = pr->in_events ? pr->in_events->size(pr->in_events) : 0, ei = 0;
   float **out = pr->audio_outputs[0].data32;
   uint32_t ch = pr->audio_outputs[0].channel_count;
   for (uint32_t i = 0; i < frames; i++) {
      while (ei < nev) {
         const clap_event_header_t *h = pr->in_events->get(pr->in_events, ei);
         if (h->time > i) break;
         if (h->space_id == CLAP_CORE_EVENT_SPACE_ID && (h->type == CLAP_EVENT_NOTE_ON || h->type == CLAP_EVENT_NOTE_OFF))
            note(t, (const clap_event_note_t *)h, h->type == CLAP_EVENT_NOTE_ON);
         ei++;
      }
      double s = 0;
      for (int k = 0; k < VOICES; k++) if (t->v[k].key >= 0) { s += sin(t->v[k].phase) * t->v[k].amp; t->v[k].phase += t->v[k].inc; }
      for (uint32_t c = 0; c < ch; c++) out[c][i] = (float)s;
   }
   return CLAP_PROCESS_CONTINUE;
}

static const void *CLAP_ABI pl_get_ext(const clap_plugin_t *p, const char *id) {
   if (!strcmp(id, CLAP_EXT_AUDIO_PORTS)) return &ports_ext;
   if (!strcmp(id, CLAP_EXT_NOTE_PORTS)) return &notes_ext;
   return NULL;
}
static void CLAP_ABI pl_on_main(const clap_plugin_t *p) {}

static const char *const features[] = {CLAP_PLUGIN_FEATURE_INSTRUMENT, CLAP_PLUGIN_FEATURE_SYNTHESIZER, NULL};
static const clap_plugin_descriptor_t descriptor = {
   .clap_version = CLAP_VERSION_INIT,
   .id = "com.lucidsoup.toneplug",
   .name = "Toneplug",
   .vendor = "lucidsoup",
   .url = "https://www.lucidsoup.com",
   .version = "1.0.0",
   .description = "Sine notes on exact frames at A4 = 440, for testing a host.",
   .features = features,
};

static uint32_t CLAP_ABI f_count(const clap_plugin_factory_t *f) { return 1; }
static const clap_plugin_descriptor_t *CLAP_ABI f_descriptor(const clap_plugin_factory_t *f, uint32_t idx) { return idx == 0 ? &descriptor : NULL; }
static const clap_plugin_t *CLAP_ABI f_create(const clap_plugin_factory_t *f, const clap_host_t *host, const char *id) {
   if (!id || strcmp(id, descriptor.id)) return NULL;
   Tone *t = calloc(1, sizeof *t);
   if (!t) return NULL;
   t->rate = 48000;
   reset_voices(t);
   t->plugin.desc = &descriptor;
   t->plugin.plugin_data = t;
   t->plugin.init = pl_init;
   t->plugin.destroy = pl_destroy;
   t->plugin.activate = pl_activate;
   t->plugin.deactivate = pl_deactivate;
   t->plugin.start_processing = pl_start;
   t->plugin.stop_processing = pl_stop;
   t->plugin.reset = pl_reset;
   t->plugin.process = pl_process;
   t->plugin.get_extension = pl_get_ext;
   t->plugin.on_main_thread = pl_on_main;
   return &t->plugin;
}
static const clap_plugin_factory_t factory = {f_count, f_descriptor, f_create};
static bool CLAP_ABI e_init(const char *path) { return true; }
static void CLAP_ABI e_deinit(void) {}
static const void *CLAP_ABI e_get_factory(const char *id) { return strcmp(id, CLAP_PLUGIN_FACTORY_ID) ? NULL : &factory; }
CLAP_EXPORT const clap_plugin_entry_t clap_entry = { .clap_version = CLAP_VERSION_INIT, .init = e_init, .deinit = e_deinit, .get_factory = e_get_factory };
