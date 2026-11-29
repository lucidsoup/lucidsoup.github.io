#!/bin/bash
# Linux Scope: a private hardware report of this computer, for analysis.
#   https://www.lucidsoup.com/usb/
#
# Run:   bash linux-scope.sh
#        (it asks for your password once, to read drive health)
# Output: a text file in your home folder. Read it before you share it.
#
# Privacy: no serial numbers, UUIDs, MAC or IP addresses, Wi-Fi names, host
# name or user name. Every line goes through a filter that removes them.
# The script changes nothing and sends nothing anywhere.

out="$HOME/linux-scope-$(date +%Y%m%d-%H%M%S).txt"
host_name="$(hostname 2>/dev/null)"
user_name="$(id -un)"
full_name="$(getent passwd "$user_name" 2>/dev/null | cut -d: -f5 | cut -d, -f1)"

scrub() {
    grep -v -i -E 'serial|uuid|wwn|guid|mac address|hwaddr|link/ether|ether |inet6? |ssid|bssid|hostname|host name|lu wwn|wwid|machine-id' |
    sed -E 's/([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}/<removed>/g;
            s/\b([0-9]{1,3}\.){3}[0-9]{1,3}\b/<removed>/g;
            s/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/<removed>/g' |
    awk -v a="$host_name" -v c="$user_name" -v d="$full_name" '
        function strip(s, w) { if (w == "" || length(w) < 3) return s; while ((i = index(s, w)) > 0) s = substr(s, 1, i - 1) "<removed>" substr(s, i + length(w)); return s }
        { $0 = strip($0, a); $0 = strip($0, c); $0 = strip($0, d); print }'
}

section() { echo ""; echo "==== $1 ===="; }
have() { command -v "$1" >/dev/null 2>&1; }

# Drive health needs root. Ask once, up front.
sudo -v 2>/dev/null && can_sudo=1 || can_sudo=0

{
    echo "Linux Scope 1.0"
    echo "Generated: $(date '+%Y-%m-%d %H:%M %z')"

    section "System"
    if [ -r /etc/os-release ]; then . /etc/os-release; echo "OS: $PRETTY_NAME"; fi
    echo "Kernel: $(uname -r) $(uname -m)"
    echo "Model: $(cat /sys/class/dmi/id/sys_vendor 2>/dev/null) $(cat /sys/class/dmi/id/product_name 2>/dev/null) $(cat /sys/class/dmi/id/product_version 2>/dev/null)"
    echo "Firmware: $(cat /sys/class/dmi/id/bios_vendor 2>/dev/null) $(cat /sys/class/dmi/id/bios_version 2>/dev/null) $(cat /sys/class/dmi/id/bios_date 2>/dev/null)"
    [ -d /sys/firmware/efi ] && echo "Boot mode: UEFI ($(cat /sys/firmware/efi/fw_platform_size 2>/dev/null)-bit)" || echo "Boot mode: BIOS / legacy"
    echo "Uptime: $(uptime -p 2>/dev/null)"

    section "CPU"
    lscpu 2>/dev/null | grep -E '^(Model name|Architecture|CPU\(s\)|Thread|Core|Socket|CPU max MHz|CPU min MHz|L2|L3|Virtualization)'
    for ld in /lib64/ld-linux-x86-64.so.2 /lib/ld-linux-x86-64.so.2 /usr/lib/ld-linux-x86-64.so.2; do
        [ -x "$ld" ] && { echo "x86-64 level: $("$ld" --help 2>/dev/null | grep -E 'x86-64-v[0-9] \(supported' | sed -E 's/ *(x86-64-v[0-9]).*/\1/' | tail -1)"; break; }
    done
    echo "Flags: $(grep -m1 -o -w -E 'sse4_1|sse4_2|ssse3|avx|avx2|aes|lm|vmx' /proc/cpuinfo | sort -u | tr '\n' ' ')"
    echo "Temperatures:"
    for z in /sys/class/hwmon/hwmon*; do
        n="$(cat "$z/name" 2>/dev/null)"
        for t in "$z"/temp*_input; do [ -r "$t" ] && echo "  $n $(basename "$t" _input): $(( $(cat "$t") / 1000 )) C"; done
    done 2>/dev/null | head -20

    section "Memory"
    free -h 2>/dev/null
    if [ "$can_sudo" = 1 ] && have dmidecode; then
        sudo dmidecode -t memory 2>/dev/null | grep -E '^\s+(Size|Type|Speed|Configured Memory Speed|Form Factor|Locator|Maximum Capacity|Number Of Devices):' | grep -v -i 'serial|asset|part'
    fi

    section "Graphics"
    lspci -nnk 2>/dev/null | grep -A3 -E 'VGA|3D|Display' | grep -v -i 'subsystem'
    echo "Session: ${XDG_SESSION_TYPE:-unknown} / ${XDG_CURRENT_DESKTOP:-unknown}"
    have glxinfo && glxinfo -B 2>/dev/null | grep -E 'OpenGL (renderer|version)|Accelerated'

    section "Network hardware and drivers"
    lspci -nnk 2>/dev/null | grep -A3 -E 'Network|Ethernet|Wireless' | grep -v -i 'subsystem'
    for i in /sys/class/net/*; do
        n="$(basename "$i")"; [ "$n" = lo ] && continue
        echo "  $n: driver $(basename "$(readlink "$i/device/driver" 2>/dev/null)" 2>/dev/null), state $(cat "$i/operstate" 2>/dev/null)"
    done

    section "Audio"
    cat /proc/asound/cards 2>/dev/null
    have pactl && pactl info 2>/dev/null | grep -E 'Server Name|Default Sink|Default Source'

    section "Drives"
    lsblk -d -o NAME,SIZE,ROTA,TRAN,MODEL,TYPE 2>/dev/null
    echo ""
    lsblk -o NAME,SIZE,FSTYPE,MOUNTPOINTS 2>/dev/null
    echo ""
    df -h -x tmpfs -x devtmpfs -x efivarfs 2>/dev/null
    if [ "$can_sudo" = 1 ] && have smartctl; then
        for d in $(lsblk -d -n -o NAME,TYPE 2>/dev/null | awk '$2 == "disk" {print $1}'); do
            echo ""
            echo "-- /dev/$d health --"
            sudo smartctl -H -A /dev/"$d" 2>/dev/null | grep -E 'overall-health|SMART Health|Reallocated_Sector|Current_Pending|Offline_Uncorrectable|Power_On_Hours|Wear_Leveling|Percentage Used|Media and Data|UDMA_CRC|Temperature_Celsius|Reported_Uncorrect'
        done
    else
        echo "(Install smartmontools for drive health: sudo pacman -S smartmontools)"
    fi

    section "USB"
    have lsusb && lsusb 2>/dev/null
    have lsusb && { echo ""; lsusb -t 2>/dev/null; }

    section "Kernel messages (errors and warnings, last 40)"
    if [ "$can_sudo" = 1 ]; then
        sudo dmesg --level=err,warn 2>/dev/null | tail -40
    else
        journalctl -k -p warning -b --no-pager 2>/dev/null | tail -40
    fi

    section "Failed services"
    systemctl --failed --no-legend 2>/dev/null || true
} 2>/dev/null | scrub > "$out"

echo ""
echo "  Linux Scope report: $out"
echo "  Read it, then share it. Nothing was sent anywhere."
echo ""
