// A test picture for test/video.mjs: videosend spout|ndi NAME WIDTH HEIGHT SECONDS
// The left half is red, the right half blue, the bottom quarter green, and the
// top left corner gets brighter with every frame. Prints "ready"; 77: not possible here.
#define COBJMACROS
#define INITGUID
#include <windows.h>
#include <d3d11.h>
#include <dxgi.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void paint(uint32_t *px, int w, int h, int n) {   // BGRA
   for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++)
         px[y * w + x] = y >= h * 3 / 4 ? 0xFF00FF00u : x < w / 2 ? 0xFFFF0000u : 0xFF0000FFu;
   for (int y = 0; y < h / 8; y++)
      for (int x = 0; x < w / 8; x++) px[y * w + x] = 0xFF000000u | (uint32_t)(n * 8 % 256) * 0x010101u;
}

typedef struct { uint32_t handle, width, height, format, usage; wchar_t descr[128]; uint32_t partner; } SpoutInfo;

static int spout(const char *name, int w, int h, int secs, uint32_t *px) {
   ID3D11Device *dev; ID3D11DeviceContext *ctx; ID3D11Texture2D *tex; IDXGIResource *res; HANDLE sh = NULL;
   if (FAILED(D3D11CreateDevice(NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, D3D11_CREATE_DEVICE_BGRA_SUPPORT, NULL, 0, D3D11_SDK_VERSION, &dev, NULL, &ctx)) &&
       FAILED(D3D11CreateDevice(NULL, D3D_DRIVER_TYPE_WARP, NULL, D3D11_CREATE_DEVICE_BGRA_SUPPORT, NULL, 0, D3D11_SDK_VERSION, &dev, NULL, &ctx))) return 77;
   D3D11_TEXTURE2D_DESC d = {.Width = w, .Height = h, .MipLevels = 1, .ArraySize = 1, .Format = DXGI_FORMAT_B8G8R8A8_UNORM, .SampleDesc = {1, 0},
                             .BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE, .MiscFlags = D3D11_RESOURCE_MISC_SHARED};
   if (FAILED(ID3D11Device_CreateTexture2D(dev, &d, NULL, &tex)) || FAILED(ID3D11Texture2D_QueryInterface(tex, &IID_IDXGIResource, (void **)&res)) ||
       FAILED(IDXGIResource_GetSharedHandle(res, &sh)) || !sh) return 77;
   char mn[300];
   snprintf(mn, sizeof mn, "%s_SpoutAccessMutex", name);
   HANDLE mu = CreateMutexA(NULL, FALSE, mn);
   HANDLE im = CreateFileMappingA(INVALID_HANDLE_VALUE, NULL, PAGE_READWRITE, 0, sizeof(SpoutInfo), name);
   SpoutInfo *si = MapViewOfFile(im, FILE_MAP_WRITE, 0, 0, 0);
   HANDLE nm = CreateFileMappingA(INVALID_HANDLE_VALUE, NULL, PAGE_READWRITE, 0, 64 * 256, "SpoutSenderNames");
   char *names = MapViewOfFile(nm, FILE_MAP_WRITE, 0, 0, 0);
   if (!si || !names) return 77;
   SpoutInfo mine = {.handle = (uint32_t)(uintptr_t)sh, .width = w, .height = h, .format = DXGI_FORMAT_B8G8R8A8_UNORM};
   *si = mine;
   char *slot = names;
   while (*slot && strcmp(slot, name) && slot < names + 63 * 256) slot += 256;
   strcpy(slot, name);
   puts("ready"); fflush(stdout);
   for (int n = 0; n < secs * 60; n++) {
      paint(px, w, h, n);
      if (WaitForSingleObject(mu, 100) == WAIT_OBJECT_0) {
         ID3D11DeviceContext_UpdateSubresource(ctx, (ID3D11Resource *)tex, 0, NULL, px, w * 4, 0);
         ID3D11DeviceContext_Flush(ctx);
         ReleaseMutex(mu);
      }
      Sleep(16);
   }
   // Leave the list as it was: the ones after this one move up.
   memmove(slot, slot + 256, (size_t)(names + 63 * 256 - slot));
   return 0;
}

typedef struct { const char *name, *groups; bool clock_video, clock_audio; } SendCreate;
typedef struct { int w, h, fourcc, rn, rd; float aspect; int format; int64_t timecode; uint8_t *data; int stride; const char *meta; int64_t ts; } NdiVideo;

static int ndi(const char *name, int w, int h, int secs, uint32_t *px) {
   char p[600];
   const char *dir = getenv("NDI_RUNTIME_DIR_V6") ? getenv("NDI_RUNTIME_DIR_V6") : getenv("NDI_RUNTIME_DIR_V5");
   if (!dir) return 77;
   snprintf(p, sizeof p, "%s\\Processing.NDI.Lib.x64.dll", dir);
   HMODULE l = LoadLibraryExA(p, NULL, LOAD_WITH_ALTERED_SEARCH_PATH);
   if (!l) return 77;
   bool (*init)(void) = (void *)GetProcAddress(l, "NDIlib_initialize");
   void *(*create)(const SendCreate *) = (void *)GetProcAddress(l, "NDIlib_send_create");
   void (*video)(void *, const NdiVideo *) = (void *)GetProcAddress(l, "NDIlib_send_send_video_v2");
   void (*destroy)(void *) = (void *)GetProcAddress(l, "NDIlib_send_destroy");
   if (!init || !create || !video || !destroy || !init()) return 77;
   SendCreate c = {.name = name, .clock_video = true};
   void *s = create(&c);
   if (!s) return 77;
   puts("ready"); fflush(stdout);
   for (int n = 0; n < secs * 30; n++) {
      paint(px, w, h, n);
      NdiVideo f = {.w = w, .h = h, .fourcc = 'B' | 'G' << 8 | 'R' << 16 | 'X' << 24, .rn = 30000, .rd = 1000, .format = 1, .timecode = INT64_MAX, .data = (uint8_t *)px, .stride = w * 4};
      video(s, &f);
   }
   destroy(s);
   return 0;
}

int main(int argc, char **argv) {
   if (argc < 6) return 2;
   int w = atoi(argv[3]), h = atoi(argv[4]), secs = atoi(argv[5]);
   uint32_t *px = malloc((size_t)w * h * 4);
   return px ? (argv[1][0] == 's' ? spout : ndi)(argv[2], w, h, secs, px) : 2;
}
