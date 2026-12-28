// A plugin file that never gets as far as being one. Built with -DCRASH it
// brings down whatever opens it; without, it hangs. The scan has to survive both.
#if defined(_WIN32)
#include <windows.h>
#define NAP() Sleep(1000)
#define EXPORT __declspec(dllexport)
#else
#include <unistd.h>
#define NAP() sleep(1)
#define EXPORT __attribute__((visibility("default")))
#endif
EXPORT void *GetPluginFactory(void) {
#if defined(CRASH)
   *(volatile int *)0 = 1;
#endif
   for (;;) NAP();
}
