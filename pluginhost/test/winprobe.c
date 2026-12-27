// A tiny Windows program for the Wine run of test/control.mjs. It prints where
// Windows thinks the cursor is, and whether each virtual key named on the
// command line is held down:
//
//     winprobe.exe 0xA0 0x41      ->  "640 360 1 0"
//
// Wine shares the cursor and the key state between all programs on one
// wineserver, so this sees what pluginhost.exe's SendInput did.

#include <windows.h>
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
   POINT p = {0, 0};
   GetCursorPos(&p);
   printf("%ld %ld", (long)p.x, (long)p.y);
   for (int i = 1; i < argc; i++) {
      int vk = (int)strtol(argv[i], NULL, 0);
      printf(" %d", (GetAsyncKeyState(vk) & 0x8000) ? 1 : 0);
   }
   printf("\n");
   return 0;
}
