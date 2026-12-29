# pluginhost — a few C files, one cc invocation, no package manager.
#
# Neither set of plugin headers is vendored here. Both are permissively licensed
# and pinned to a tag below, so `make` fetches them once and nothing in this
# repository has to carry someone else's source.
#
#   CLAP  MIT,         header-only, free-audio/clap
#   VST3  BSD 3-clause, one header, steinbergmedia/vst3_c_api
#
# The BSD C binding is what makes VST3 possible here at all: the main VST3 SDK
# is C++ and dual-licensed GPLv3 / proprietary, which would be a dependency and
# a licence decision rather than a download.

CLAP_TAG  ?= 1.2.10
CLAP_DIR  ?= clap
VST3_TAG  ?= v3.8.1_build_84
VST3_DIR  ?= vst3
CFLAGS    ?= -O2 -std=c11 -Wall -Wextra -Wno-unused-parameter
CPPFLAGS  += -I$(CLAP_DIR)/include -I$(VST3_DIR)
LDLIBS    += -lm

UNAME := $(shell uname -s)
ifeq ($(UNAME),Darwin)
  # Quartz events and the Accessibility check, for remote control (untested).
  LDLIBS += -framework ApplicationServices -framework CoreFoundation -lpthread
else
  # X11 is not linked: input_x11.c opens it with dlopen when control is asked for.
  LDLIBS += -ldl -lpthread
endif

# Each input_*.c compiles to nothing except on its own platform, so one list
# serves all three.
SRC  := host.c compat.c control.c video.c clap_backend.c vst3_backend.c \
        input_x11.c input_win.c input_mac.c
HDRS := host.h compat.h control.h video.h $(CLAP_DIR)/include/clap/clap.h $(VST3_DIR)/vst3_c_api.h

# Windows, cross-compiled with mingw-w64. Static libgcc, so the .exe needs no
# extra DLL next to it; ws2_32 for sockets, bcrypt for the token, shell32 to
# open the browser and read the wide command line, user32 for remote control.
WINCC      ?= x86_64-w64-mingw32-gcc
WIN_CFLAGS ?= -O2 -std=c11 -Wall -Wextra -Wno-unused-parameter
WIN_LIBS   := -static-libgcc -lws2_32 -lbcrypt -lshell32 -luser32 -lole32 -ld3d11 -ldxgi -ldxguid -lm

.PHONY: all clean distclean test win win-test-plugins test-win
all: pluginhost

$(CLAP_DIR)/include/clap/clap.h:
	@echo "  fetching the CLAP $(CLAP_TAG) headers (MIT)…"
	@rm -rf $(CLAP_DIR)
	@git -c advice.detachedHead=false clone --quiet --depth 1 --branch $(CLAP_TAG) https://github.com/free-audio/clap.git $(CLAP_DIR)
	@echo "  done."

$(VST3_DIR)/vst3_c_api.h:
	@echo "  fetching the VST3 $(VST3_TAG) C API header (BSD 3-clause)…"
	@rm -rf $(VST3_DIR)
	@git -c advice.detachedHead=false clone --quiet --depth 1 --branch $(VST3_TAG) https://github.com/steinbergmedia/vst3_c_api.git $(VST3_DIR)
	@echo "  done."

pluginhost: $(SRC) $(HDRS)
	$(CC) $(CFLAGS) $(CPPFLAGS) -o $@ $(SRC) $(LDFLAGS) $(LDLIBS)

# Plugins of our own, so the host can be proven end to end on a machine with no
# plugins installed at all; test/suite.mjs measures the host against them.
test/gainplug.clap: test/gainplug.c $(HDRS)
	$(CC) $(CFLAGS) $(CPPFLAGS) -shared -fPIC -fvisibility=hidden -o $@ test/gainplug.c $(LDLIBS)

test/toneplug.clap: test/toneplug.c $(HDRS)
	$(CC) $(CFLAGS) -D_DEFAULT_SOURCE $(CPPFLAGS) -shared -fPIC -fvisibility=hidden -o $@ test/toneplug.c $(LDLIBS)

ifeq ($(UNAME),Darwin)
# A real bundle, because that is the only kind of VST3 a Mac has.
test/gainvst.vst3: test/gainvst.c $(HDRS)
	mkdir -p $@/Contents/MacOS
	printf '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>gainvst</string><key>CFBundleIdentifier</key><string>com.lucidsoup.gainvst</string></dict></plist>' > $@/Contents/Info.plist
	$(CC) $(CFLAGS) $(CPPFLAGS) -bundle -fvisibility=hidden -o $@/Contents/MacOS/gainvst test/gainvst.c $(LDLIBS)
else
test/gainvst.vst3: test/gainvst.c $(HDRS)
	$(CC) $(CFLAGS) $(CPPFLAGS) -shared -fPIC -fvisibility=hidden -o $@ test/gainvst.c $(LDLIBS)
endif

test: pluginhost test/gainplug.clap test/gainvst.vst3 test/toneplug.clap
	./test/run.sh

# ------------------------------------------------------------------ Windows

win: pluginhost.exe

# windows.manifest: without it plugins that use modern Windows controls do not load.
WINRES     ?= $(if $(findstring mingw32-gcc,$(WINCC)),x86_64-w64-mingw32-windres,windres)
pluginhost.exe: $(SRC) $(HDRS) windows.rc windows.manifest
	$(WINRES) -O coff windows.rc windows.res.o
	$(WINCC) $(WIN_CFLAGS) $(CPPFLAGS) -o $@ $(SRC) windows.res.o $(WIN_LIBS)

# The same two fixtures as Windows DLLs. They live in wintest/, outside the
# folder the Linux suite scans, so they never overwrite or confuse the Linux
# ones that `make test` uses. gainvst is the older single-file layout: a DLL
# named .vst3.
win-test-plugins: wintest/gainplug.clap wintest/gainvst.vst3 wintest/winprobe.exe wintest/videosend.exe

wintest/gainplug.clap: test/gainplug.c $(HDRS)
	@mkdir -p wintest
	$(WINCC) $(WIN_CFLAGS) $(CPPFLAGS) -shared -static-libgcc -o $@ test/gainplug.c

wintest/gainvst.vst3: test/gainvst.c $(HDRS)
	@mkdir -p wintest
	$(WINCC) $(WIN_CFLAGS) $(CPPFLAGS) -shared -static-libgcc -o $@ test/gainvst.c

# Sends a moving test picture by Spout or NDI, for test/video.mjs.
wintest/videosend.exe: test/videosend.c
	@mkdir -p wintest
	$(WINCC) $(WIN_CFLAGS) -static-libgcc -o $@ test/videosend.c -ld3d11 -ldxgi -ldxguid

# Reads the cursor and key state, so the Wine run can check remote control.
wintest/winprobe.exe: test/winprobe.c
	@mkdir -p wintest
	$(WINCC) $(WIN_CFLAGS) -o $@ test/winprobe.c -static-libgcc

# The node suite against pluginhost.exe under Wine, where Wine runs at all.
test-win: win win-test-plugins
	./test/run-wine.sh

clean:
	rm -f pluginhost pluginhost.exe test/gainplug.clap test/gainvst.vst3 test/toneplug.clap
	rm -rf wintest

distclean: clean
	rm -rf $(CLAP_DIR) $(VST3_DIR)
