#!/bin/bash
# Mac Scope: a private hardware report of this Mac, for analysis.
#   https://www.lucidsoup.com/usb/
#
# Run:   bash mac-scope.sh
# Output: a text file on the Desktop. It opens in TextEdit so you can read it
#         before you share it.
#
# Privacy: uses system_profiler's "mini" level, which Apple designed to leave
# out personal information, then removes serial numbers, UUIDs, the computer
# and user names, network addresses and Wi-Fi names a second time.
# The script changes nothing and sends nothing anywhere.
# Works with Mac OS X 10.6 and later (bash 3.2).

out="$HOME/Desktop/mac-scope-$(date +%Y%m%d-%H%M%S).txt"
host_name="$(scutil --get ComputerName 2>/dev/null)"
local_name="$(scutil --get LocalHostName 2>/dev/null)"
user_name="$(id -un)"
full_name="$(id -F 2>/dev/null)"

# Second pass: drop any line that names an identifier, and blank out the
# computer and user names wherever else they appear.
scrub() {
    grep -v -i -E 'serial|uuid|udid|computer name|user name|host ?name|mac address|ethernet address|hardware address|ipv4|ipv6|ip address|router|dns|ssid|network name|bssid|wi-fi address|bluetooth address|address:.*([0-9a-f]{2}[:-]){5}' |
    sed -E 's/([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}/<removed>/g' |
    awk -v a="$host_name" -v b="$local_name" -v c="$user_name" -v d="$full_name" '
        function strip(s, w) { if (w == "" || length(w) < 3) return s; while ((i = index(s, w)) > 0) s = substr(s, 1, i - 1) "<removed>" substr(s, i + length(w)); return s }
        { $0 = strip($0, a); $0 = strip($0, b); $0 = strip($0, c); $0 = strip($0, d); print }'
}

section() {
    echo ""
    echo "==== $1 ===="
}

{
    echo "Mac Scope 1.0"
    echo "Generated: $(date '+%Y-%m-%d %H:%M %z')"

    section "macOS"
    sw_vers 2>/dev/null
    echo "Kernel: $(uname -r) $(uname -m)"
    echo "Uptime: $(uptime | sed -E 's/.*up ([^,]+),.*/\1/')"

    section "CPU and memory"
    sysctl -n machdep.cpu.brand_string 2>/dev/null
    echo "Cores: $(sysctl -n hw.physicalcpu 2>/dev/null) physical, $(sysctl -n hw.logicalcpu 2>/dev/null) logical"
    echo "Memory: $(( $(sysctl -n hw.memsize) / 1073741824 )) GB"
    echo "CPU features: $(sysctl -n machdep.cpu.features 2>/dev/null | tr ' ' '\n' | grep -E '^(SSE4\.1|SSE4\.2|AVX1\.0|AVX)$' | tr '\n' ' ')"
    echo "CPU features (7): $(sysctl -n machdep.cpu.leaf7_features 2>/dev/null | tr ' ' '\n' | grep -E '^(AVX2|BMI2)$' | tr '\n' ' ')"

    for t in SPHardwareDataType SPMemoryDataType SPDisplaysDataType SPSerialATADataType SPNVMeDataType \
             SPStorageDataType SPUSBDataType SPThunderboltDataType SPFireWireDataType SPAudioDataType \
             SPPowerDataType SPAirPortDataType SPBluetoothDataType; do
        r="$(system_profiler -detailLevel mini "$t" 2>/dev/null)"
        if [ -n "$r" ]; then
            section "$t"
            echo "$r"
        fi
    done

    section "Disk health"
    for d in $(diskutil list 2>/dev/null | awk '/^\/dev\/disk[0-9]+/ {print $1}'); do
        echo "$d: $(diskutil info "$d" 2>/dev/null | awk -F: '/SMART Status|Solid State|Media Name|Disk Size|Protocol/ {gsub(/^ +/, "", $2); printf "%s=%s; ", $1, $2}' | sed -E 's/  +/ /g')"
    done

    section "Space on the startup disk"
    df -h / | awk 'NR == 2 {print "Size " $2 ", used " $3 ", free " $4 " (" $5 " full)"}'

    section "Boot"
    nvram -p 2>/dev/null | grep -E '^(boot-args|csr-active-config)' || echo "(no custom boot settings)"
    if [ -d /Library/Application\ Support/Dortania ] || [ -d /Library/Application\ Support/Dortania/ ]; then
        echo "OpenCore Legacy Patcher: installed"
    fi
} 2>/dev/null | scrub > "$out"

echo ""
echo "  Mac Scope report: $out"
echo "  Read it, then share it. Nothing was sent anywhere."
echo ""
open -e "$out" 2>/dev/null
