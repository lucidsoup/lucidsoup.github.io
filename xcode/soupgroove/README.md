# SoupGroove

SoupGroove is a 16-pad groovebox for iPhone and iPad.

- 16 pads with a built-in kit. All pitched sounds use A4 = 432 Hz.
- A 16-step sequencer with swing.
- **SAMPLE** mode: hold a pad to record from the microphone onto that pad.
- **REC**: play pads while the pattern runs. Each hit goes into the nearest step.
- Master effects: drive, filter, delay (synchronized to the tempo) and reverb.
- Two AUv3 effect slots after the built-in effects.

Minimum system: iOS 18.

## Build

Use the Xcode Cloud Bench at <https://www.lucidsoup.com/xcode/>.

| Field | Value |
|---|---|
| Source repo | empty |
| Project folder | `xcode/soupgroove` |
| Platform | iOS Simulator, or iOS device |
| Action | Build, Test, Archive or Upload to TestFlight |

The workflow makes `SoupGroove.xcodeproj` from `project.yml`.

To install on an iPhone, use **Upload to TestFlight**. See section 5 of
`xcode/README.md` for the App Store Connect setup.

## Controls

| Control | Function |
|---|---|
| ▶ / ■ | Starts and stops the pattern. |
| REC | Records pad hits into the pattern. REC also starts the pattern. |
| BPM | Select − or +, or drag the number up or down. The range is 40 to 220. |
| SWING | Delays every second step. The range is 0 to 40 %. |
| Trash | Clears all steps of all pads. |
| PLAY / SAMPLE | Sets what a pad does when you touch it. |
| Step grid | Shows the 16 steps of the selected pad. Touch a step to set or clear it. |

### Record a sound onto a pad

1. Select **SAMPLE**.
2. Hold a pad. The first time, iOS asks for microphone access. Allow it, then hold the pad again.
3. Make the sound. The bar at the bottom of the pad shows the level.
4. Release the pad. The app removes the silence, sets the level and plays the result.

The maximum length is 8 seconds. To go back to the kit sound, select **KIT SOUND** on the **PAD** page.

### Record hits into the pattern

1. Select **PLAY**.
2. Select **REC**. The pattern starts.
3. Play the pads. Each hit goes into the nearest step: a hit in the first half of a step goes on that step, and a hit in the second half goes on the next step.
4. Select **REC** again to stop recording. The pattern continues.

## Pages

| Page | Contents |
|---|---|
| PAD | Volume and pitch (±12 semitones) of the selected pad. **CLEAR STEPS** clears the steps of the selected pad. |
| FX | **FILTER**: turn left for low-pass, right for high-pass. **DRIVE**: distortion. **DELAY**: time, mix and feedback. **REVERB**: room and mix. |
| PLUG-INS | Two AUv3 effect slots. **+ ADD AUv3 EFFECT** lists the effects on the device. **EDIT** opens the plugin screen. **ON / OFF** bypasses the plugin. **✕** removes it. |

The signal path is: pads → drive → filter → delay → reverb → slot 1 → slot 2 → output.

## Saved data

The app saves these items in its Documents folder:

- The pattern, tempo, swing, pad volume and pitch, and FX settings.
- Recorded pad sounds.
- The plugins in the slots, with their settings.

## Files

| File | Function |
|---|---|
| `Sources/Audio/Core.swift` | Real-time sequencer and sample voices. No locks and no memory allocation on the audio thread. |
| `Sources/Audio/AudioEngine.swift` | Audio session, effects, AUv3 slots, and microphone capture. |
| `Sources/Audio/Kit.swift` | The built-in kit, made at start-up. |
| `Sources/Audio/SampleTools.swift` | Tuning (A4 = 432 Hz), resampling, trimming and normalizing. |
| `Sources/Model/GrooveStore.swift` | Screen state and the link to the audio engine. |
| `Sources/Model/Storage.swift` | Save and load. |
| `Sources/UI/` | The screens. |
| `Tests/` | Timing, recording, tuning and sample-processing tests. |
