// See video.h.
#include "video.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#define MAX_SIDE 16384

// ------------------------------------------------------------- shared by both

typedef enum { PX_BGRA, PX_RGBA, PX_RGB10A2, PX_RGBA16, PX_RGBA16F } PxKind;

static uint8_t half_to_byte(uint16_t h) {
   if (h & 0x8000) return 0;
   int   e = (h >> 10) & 31, m = h & 1023;
   float f = e == 31 ? 1.f : e ? ldexpf((float)(m + 1024), e - 25) : ldexpf((float)m, -24);
   return f >= 1.f ? 255 : (uint8_t)(f * 255.f + .5f);
}

static void pixel(const uint8_t *p, PxKind k, uint32_t o[3]) {
   switch (k) {
      case PX_BGRA: o[0] += p[2]; o[1] += p[1]; o[2] += p[0]; return;
      case PX_RGBA: o[0] += p[0]; o[1] += p[1]; o[2] += p[2]; return;
      case PX_RGB10A2: {
         uint32_t v;
         memcpy(&v, p, 4);
         o[0] += (v & 1023) >> 2; o[1] += ((v >> 10) & 1023) >> 2; o[2] += ((v >> 20) & 1023) >> 2;
         return;
      }
      default: {
         uint16_t v[3];
         memcpy(v, p, 6);
         for (int i = 0; i < 3; i++) o[i] += k == PX_RGBA16 ? v[i] >> 8 : half_to_byte(v[i]);
      }
   }
}

// Copies into out as opaque RGBA, made smaller when it is wider than max_w. Each
// pixel is the mean of four spots in the area it stands for.
static bool take(Picture *out, const uint8_t *src, size_t pitch, uint32_t w, uint32_t h, PxKind k,
                 uint32_t max_w) {
   if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) return false;
   uint32_t ow = max_w && w > max_w ? max_w : w;
   uint32_t oh = (uint32_t)((uint64_t)h * ow / w);
   if (!oh) oh = 1;
   if (oh > MAX_SIDE / 2) oh = MAX_SIDE / 2;
   size_t need = (size_t)ow * oh * 4, bpp = k >= PX_RGBA16 ? 8 : 4;
   if (need > out->cap) {
      uint8_t *n = realloc(out->px, need);
      if (!n) return false;
      out->px = n;
      out->cap = need;
   }
   out->w = ow;
   out->h = oh;
   uint8_t *d = out->px;
   if (ow == w && oh == h) {
      for (uint32_t y = 0; y < h; y++) {
         const uint8_t *p = src + y * pitch;
         for (uint32_t x = 0; x < w; x++, p += bpp, d += 4) {
            uint32_t o[3] = {0};
            pixel(p, k, o);
            d[0] = (uint8_t)o[0]; d[1] = (uint8_t)o[1]; d[2] = (uint8_t)o[2]; d[3] = 255;
         }
      }
      return true;
   }
   for (uint32_t y = 0; y < oh; y++) {
      const uint8_t *r0 = src + ((uint64_t)(4 * y + 1) * h / (4 * oh)) * pitch;
      const uint8_t *r1 = src + ((uint64_t)(4 * y + 3) * h / (4 * oh)) * pitch;
      for (uint32_t x = 0; x < ow; x++, d += 4) {
         size_t   a = (size_t)((uint64_t)(4 * x + 1) * w / (4 * ow)) * bpp;
         size_t   b = (size_t)((uint64_t)(4 * x + 3) * w / (4 * ow)) * bpp;
         uint32_t o[3] = {0};
         pixel(r0 + a, k, o); pixel(r0 + b, k, o); pixel(r1 + a, k, o); pixel(r1 + b, k, o);
         d[0] = (uint8_t)(o[0] / 4); d[1] = (uint8_t)(o[1] / 4); d[2] = (uint8_t)(o[2] / 4); d[3] = 255;
      }
   }
   return true;
}

static void list_one(Buf *b, int *n, const char *kind, const char *name) {
   char id[600];
   snprintf(id, sizeof id, "%s:%s", kind, name);
   buf_str(b, (*n)++ ? ",{\"id\":" : "{\"id\":");
   buf_json(b, id);
   buf_str(b, ",\"name\":");
   buf_json(b, name);
   buf_fmt(b, ",\"kind\":\"%s\"}", kind);
}

// ----------------------------------------------------------------------- NDI
// Only what is used here, laid out as in the public NDI SDK. The functions come
// from the runtime on this computer; without one there simply are no sources.

typedef struct { const char *name, *url; } NdiSource;
typedef struct { bool local; const char *groups, *ips; } NdiFindCreate;
typedef struct {
   NdiSource   source;
   int         color, bandwidth;
   bool        fields;
   const char *name;
} NdiRecvCreate;
typedef struct {
   int         w, h, fourcc, rate_n, rate_d;
   float       aspect;
   int         format;
   int64_t     timecode;
   uint8_t    *data;
   int         stride;
   const char *metadata;
   int64_t     timestamp;
} NdiVideo;

static struct {
   bool  tried, ok;
   void *find;
   bool (*initialize)(void);
   void *(*find_create)(const NdiFindCreate *);
   bool (*find_wait)(void *, uint32_t);
   const NdiSource *(*find_sources)(void *, uint32_t *);
   void *(*recv_create)(const NdiRecvCreate *);
   void (*recv_destroy)(void *);
   int (*recv_capture)(void *, NdiVideo *, void *, void *, uint32_t);
   void (*recv_free)(void *, const NdiVideo *);
   int (*recv_count)(void *);
} ndi;
static Mutex ndi_mu;   // zero is a valid lock on Windows; elsewhere video_start() sets it up

static void *ndi_library(void) {
#if defined(_WIN32)
   const char *file = "Processing.NDI.Lib.x64.dll";
#elif defined(__APPLE__)
   const char *file = "libndi.dylib";
#else
   const char *file = "libndi.so";
#endif
   const char *envs[] = {"NDI_RUNTIME_DIR_V6", "NDI_RUNTIME_DIR_V5"};
   for (int i = 0; i < 2; i++) {
      char *dir = env_get(envs[i]);
      if (!dir) continue;
      char *p = path_join(dir, file);
      void *l = is_file(p) ? lib_open(p) : NULL;
      free(p);
      free(dir);
      if (l) return l;
   }
#if defined(__APPLE__)
   return is_file("/usr/local/lib/libndi.dylib") ? lib_open("/usr/local/lib/libndi.dylib") : NULL;
#elif defined(_WIN32)
   return NULL;   // never by bare name: that would search folders anybody can write to
#else
   const char *so[] = {"libndi.so.6", "libndi.so.5"};
   for (int i = 0; i < 2; i++) {
      void *l = lib_open(so[i]);
      if (l) return l;
   }
   return NULL;
#endif
}

// With ndi_mu held.
static bool ndi_ready(void) {
   if (ndi.tried) return ndi.ok;
   ndi.tried = true;
   void *l = ndi_library();
   if (!l) return false;
#define SYM(field, name) (*(void **)&ndi.field = lib_sym(l, "NDIlib_" name))
   bool all = SYM(initialize, "initialize") && SYM(find_create, "find_create_v2") &&
              SYM(find_wait, "find_wait_for_sources") && SYM(find_sources, "find_get_current_sources") &&
              SYM(recv_create, "recv_create_v3") && SYM(recv_destroy, "recv_destroy") &&
              SYM(recv_capture, "recv_capture_v2") && SYM(recv_free, "recv_free_video_v2") &&
              SYM(recv_count, "recv_get_no_connections");
#undef SYM
   if (!all || !ndi.initialize()) return false;
   NdiFindCreate c = {.local = true};
   ndi.find = ndi.find_create(&c);
   if (!ndi.find) return false;
   ndi.find_wait(ndi.find, 1500);   // the first look takes a moment
   return ndi.ok = true;
}

static const NdiSource *ndi_find(const char *name) {
   uint32_t         n = 0;
   const NdiSource *s = ndi.find_sources(ndi.find, &n);
   for (uint32_t i = 0; i < n; i++)
      if (s[i].name && !strcmp(s[i].name, name)) return s + i;
   return NULL;
}

// --------------------------------------------------------------------- Spout

#if defined(_WIN32)
#define COBJMACROS
#define INITGUID
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11.h>
#include <dxgi.h>

// What a sender leaves in shared memory under its own name.
typedef struct {
   uint32_t handle, width, height, format, usage;
   wchar_t  descr[128];
   uint32_t partner;
} SpoutInfo;

static bool spout_info(const char *name, SpoutInfo *out) {
   HANDLE m = OpenFileMappingA(FILE_MAP_READ, FALSE, name);
   if (!m) return false;
   const void *p = MapViewOfFile(m, FILE_MAP_READ, 0, 0, sizeof *out);
   if (p) memcpy(out, p, sizeof *out);
   if (p) UnmapViewOfFile(p);
   CloseHandle(m);
   return p && out->handle && out->width && out->height;
}

static void spout_list(Buf *b, int *n) {
   HANDLE m = OpenFileMappingA(FILE_MAP_READ, FALSE, "SpoutSenderNames");
   if (!m) return;
   const char *p = MapViewOfFile(m, FILE_MAP_READ, 0, 0, 0);
   MEMORY_BASIC_INFORMATION mi;
   if (p && VirtualQuery(p, &mi, sizeof mi)) {
      size_t slots = mi.RegionSize / 256;
      for (size_t i = 0; i < slots && i < 256; i++) {
         char name[257] = {0};
         memcpy(name, p + i * 256, 256);
         if (!name[0]) break;
         SpoutInfo si;
         if (spout_info(name, &si)) list_one(b, n, "spout", name);   // some leave their name behind
      }
   }
   if (p) UnmapViewOfFile(p);
   CloseHandle(m);
}
#endif

// ------------------------------------------------------------------ the two in one

struct Video {
   char  name[512];
   void *recv;           // NDI
   uint64_t quiet;       // since when nothing came
#if defined(_WIN32)
   ID3D11Device        *dev;
   ID3D11DeviceContext *ctx;
   ID3D11Texture2D     *tex, *stage;
   IDXGIKeyedMutex     *keyed;
   HANDLE               access;
   SpoutInfo            info;
#endif
};

#if defined(_WIN32)
static void spout_drop(Video *v) {
   if (v->keyed) IDXGIKeyedMutex_Release(v->keyed);
   if (v->stage) ID3D11Texture2D_Release(v->stage);
   if (v->tex) ID3D11Texture2D_Release(v->tex);
   if (v->ctx) ID3D11DeviceContext_Release(v->ctx);
   if (v->dev) ID3D11Device_Release(v->dev);
   if (v->access) CloseHandle(v->access);
   v->keyed = NULL; v->stage = v->tex = NULL; v->ctx = NULL; v->dev = NULL; v->access = NULL;
}

// A texture opens only on the graphics card it lives on, so each one is tried.
static bool spout_take(Video *v) {
   spout_drop(v);
   IDXGIFactory1 *f = NULL;
   if (FAILED(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&f))) return false;
   IDXGIAdapter1 *a = NULL;
   for (UINT i = 0; !v->tex && IDXGIFactory1_EnumAdapters1(f, i, &a) == S_OK; i++) {
      if (SUCCEEDED(D3D11CreateDevice((IDXGIAdapter *)a, D3D_DRIVER_TYPE_UNKNOWN, NULL,
                                      D3D11_CREATE_DEVICE_BGRA_SUPPORT, NULL, 0, D3D11_SDK_VERSION,
                                      &v->dev, NULL, &v->ctx))) {
         HANDLE h = (HANDLE)(intptr_t)(int32_t)v->info.handle;
         if (FAILED(ID3D11Device_OpenSharedResource(v->dev, h, &IID_ID3D11Texture2D, (void **)&v->tex))) {
            v->tex = NULL;
            ID3D11DeviceContext_Release(v->ctx);
            ID3D11Device_Release(v->dev);
            v->ctx = NULL;
            v->dev = NULL;
         }
      }
      IDXGIAdapter1_Release(a);
   }
   IDXGIFactory1_Release(f);
   if (!v->tex) return false;
   D3D11_TEXTURE2D_DESC d;
   ID3D11Texture2D_GetDesc(v->tex, &d);
   if (d.MiscFlags & D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX)
      ID3D11Texture2D_QueryInterface(v->tex, &IID_IDXGIKeyedMutex, (void **)&v->keyed);
   d.MipLevels = d.ArraySize = 1;
   d.SampleDesc.Count = 1;
   d.SampleDesc.Quality = 0;
   d.Usage = D3D11_USAGE_STAGING;
   d.BindFlags = d.MiscFlags = 0;
   d.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
   if (FAILED(ID3D11Device_CreateTexture2D(v->dev, &d, NULL, &v->stage))) {
      v->stage = NULL;
      return false;
   }
   char mutex[600];
   snprintf(mutex, sizeof mutex, "%s_SpoutAccessMutex", v->name);
   v->access = OpenMutexA(SYNCHRONIZE | MUTEX_MODIFY_STATE, FALSE, mutex);
   return true;
}

static int spout_next(Video *v, Picture *out, uint32_t max_w) {
   SpoutInfo si;
   if (!spout_info(v->name, &si)) return -1;
   // Another size, or the program started again: another texture.
   if (!v->tex || si.handle != v->info.handle || si.width != v->info.width ||
       si.height != v->info.height || si.format != v->info.format) {
      v->info = si;
      if (!spout_take(v)) return 0;
   }
   if (v->keyed) {
      if (IDXGIKeyedMutex_AcquireSync(v->keyed, 0, 60) != S_OK) return 0;
   } else if (v->access) {
      DWORD w = WaitForSingleObject(v->access, 60);
      if (w != WAIT_OBJECT_0 && w != WAIT_ABANDONED) return 0;
   }
   ID3D11DeviceContext_CopySubresourceRegion(v->ctx, (ID3D11Resource *)v->stage, 0, 0, 0, 0,
                                             (ID3D11Resource *)v->tex, 0, NULL);
   ID3D11DeviceContext_Flush(v->ctx);
   if (v->keyed) IDXGIKeyedMutex_ReleaseSync(v->keyed, 0);
   else if (v->access) ReleaseMutex(v->access);

   D3D11_TEXTURE2D_DESC d;
   ID3D11Texture2D_GetDesc(v->stage, &d);
   PxKind k;
   switch (d.Format) {
      case DXGI_FORMAT_B8G8R8A8_UNORM: case DXGI_FORMAT_B8G8R8X8_UNORM: case DXGI_FORMAT_B8G8R8A8_UNORM_SRGB:
      case DXGI_FORMAT_B8G8R8X8_UNORM_SRGB: case DXGI_FORMAT_B8G8R8A8_TYPELESS: case DXGI_FORMAT_B8G8R8X8_TYPELESS: k = PX_BGRA; break;
      case DXGI_FORMAT_R8G8B8A8_UNORM: case DXGI_FORMAT_R8G8B8A8_UNORM_SRGB: case DXGI_FORMAT_R8G8B8A8_TYPELESS: k = PX_RGBA; break;
      case DXGI_FORMAT_R10G10B10A2_UNORM: k = PX_RGB10A2; break;
      case DXGI_FORMAT_R16G16B16A16_UNORM: k = PX_RGBA16; break;
      case DXGI_FORMAT_R16G16B16A16_FLOAT: k = PX_RGBA16F; break;
      default: return -2;
   }
   D3D11_MAPPED_SUBRESOURCE m;
   HRESULT hr = ID3D11DeviceContext_Map(v->ctx, (ID3D11Resource *)v->stage, 0, D3D11_MAP_READ, 0, &m);
   if (FAILED(hr)) {
      spout_drop(v);          // the card was reset: open it again next time
      return 0;
   }
   bool ok = take(out, m.pData, m.RowPitch, d.Width, d.Height, k, max_w);
   ID3D11DeviceContext_Unmap(v->ctx, (ID3D11Resource *)v->stage, 0);
   return ok;
}
#endif

void video_start(void) { mutex_init(&ndi_mu); }

void video_list_json(Buf *b) {
   int  n = 0;
   bool has_spout = false;
   buf_str(b, "{\"sources\":[");
#if defined(_WIN32)
   has_spout = true;
   spout_list(b, &n);
#endif
   mutex_lock(&ndi_mu);
   bool has_ndi = ndi_ready();
   if (has_ndi) {
      uint32_t         count = 0;
      const NdiSource *s = ndi.find_sources(ndi.find, &count);
      for (uint32_t i = 0; i < count && i < 256; i++)
         if (s[i].name && s[i].name[0] && strlen(s[i].name) < 500) list_one(b, &n, "ndi", s[i].name);
   }
   mutex_unlock(&ndi_mu);
   buf_fmt(b, "],\"ndi\":%s,\"spout\":%s}", has_ndi ? "true" : "false", has_spout ? "true" : "false");
}

Video *video_open(const char *id, char *why, size_t cap) {
   Video *v = calloc(1, sizeof *v);
   if (!v) return NULL;
   snprintf(why, cap, "There is no such picture now.");
   const char *name = strchr(id, ':');
   if (!name || strlen(++name) >= sizeof v->name) goto no;
   strcpy(v->name, name);
   v->quiet = now_ms();
#if defined(_WIN32)
   if (!strncmp(id, "spout:", 6)) {
      if (!spout_info(v->name, &v->info)) goto no;
      if (spout_take(v)) return v;
      snprintf(why, cap, "This Spout picture could not be opened on any graphics card.");
      spout_drop(v);
      goto no;
   }
#endif
   if (!strncmp(id, "ndi:", 4)) {
      mutex_lock(&ndi_mu);
      const NdiSource *s = ndi_ready() ? ndi_find(v->name) : NULL;
      if (s) {
         // RGBA, whole frames, the full picture.
         NdiRecvCreate c = {.source = *s, .color = 2, .bandwidth = 100, .fields = false, .name = "SoupTV"};
         v->recv = ndi.recv_create(&c);
      }
      mutex_unlock(&ndi_mu);
      if (v->recv) return v;
   }
no:
   free(v);
   return NULL;
}

int video_next(Video *v, Picture *out, uint32_t max_w) {
#if defined(_WIN32)
   if (!v->recv) return spout_next(v, out, max_w);
#endif
   int      got = 0;
   NdiVideo f;
   // Wait for one, then skip to the newest that is there already.
   for (uint32_t wait = 100;; wait = 0) {
      memset(&f, 0, sizeof f);
      int t = ndi.recv_capture(v->recv, &f, NULL, NULL, wait);
      if (t != 1) break;
      const int rgba = 'R' | 'G' << 8 | 'B' << 16 | 'A' << 24, rgbx = 'R' | 'G' << 8 | 'B' << 16 | 'X' << 24;
      if (f.data && f.w > 0 && f.h > 0 && f.stride >= f.w * 4 && (f.fourcc == rgba || f.fourcc == rgbx))
         got = take(out, f.data, (size_t)f.stride, (uint32_t)f.w, (uint32_t)f.h, PX_RGBA, max_w);
      ndi.recv_free(v->recv, &f);
   }
   if (got) v->quiet = now_ms();
   else if (now_ms() - v->quiet > 5000 && !ndi.recv_count(v->recv)) return -1;
   return got;
}

void video_close(Video *v) {
   if (!v) return;
#if defined(_WIN32)
   spout_drop(v);
#endif
   if (v->recv) ndi.recv_destroy(v->recv);
   free(v);
}
