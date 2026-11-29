# Xcode Cloud Bench

This system runs Xcode on a GitHub-hosted Mac. You control it from a web page:
<https://www.lucidsoup.com/xcode/>.

There are two parts:

| Part | File | Function |
|---|---|---|
| Workflow | `.github/workflows/xcode.yml` | Runs on a `macos-26` runner. Builds, tests, archives or uploads to TestFlight. |
| Control page | `xcode/index.html` | Starts the workflow, shows the steps live, and gives the output files. |

The page does not run Xcode. It sends requests to the GitHub API only.

## 1. Make a GitHub token

1. Go to GitHub → **Settings** → **Developer settings** → **Fine-grained tokens**.
2. Select **Generate new token**.
3. Set **Repository access** to **Only select repositories**. Select the workflow repository.
4. Set these permissions:
   - **Actions**: Read and write
   - **Metadata**: Read
5. Set an expiry date. Generate the token.

## 2. Run a build

1. Open <https://www.lucidsoup.com/xcode/>.
2. Paste the token. Select **Connect**.
3. In **Source repo**, type the repository (`owner/name`). Leave it empty to build the workflow repository.
4. Set **Project folder** if the `.xcodeproj` or `.xcworkspace` is not at the top level.
5. Set **Scheme**. Leave it empty to use the first scheme.
6. Select **Platform** and **Action**.
7. Select **Run on the Mac**.

A run starts in 10 to 60 seconds. Select the run in the list to see each step.
When the run completes, the **Outputs** list shows a ZIP file. The ZIP file
stays available for 7 days.

## 3. Actions

| Action | Code signing | Output |
|---|---|---|
| Build | None | `.app` in a ZIP, plus `build.log` and `.xcresult` |
| Test | None | `test.xcresult`, `build.log` |
| Archive (unsigned) | None | Unsigned `.ipa` (iOS) or `.app` (macOS), and the `.xcarchive` |
| Upload to TestFlight | Automatic, in the cloud | The build goes to App Store Connect |

An unsigned `.ipa` does not install on a device. Sign it first.

## 4. Private repositories

**Caution:** The `lucidsoup.github.io` repository is public, so its run logs and output files are public.

For this reason, the workflow stops if the source repository is private. To
build a private repository:

1. Copy `.github/workflows/xcode.yml` into the private repository.
2. Give the token access to that repository.
3. On the page, set **Workflow repo** to the private repository. Select **Connect**.

A private repository uses your Actions minutes. macOS minutes cost 10 times
more than Linux minutes. A public repository uses no minutes.

To build a different private repository from a private workflow repository,
add a repository secret named `SOURCE_TOKEN`. The secret is a token with
**Contents: Read** on the source repository.

## 5. TestFlight setup

Do these steps one time in the workflow repository.

1. In App Store Connect, go to **Users and Access** → **Integrations** → **App Store Connect API**.
2. Make a team key with the **Admin** role. Cloud signing needs this role.
3. Download the `.p8` file. You can download it one time only.
4. In GitHub, go to the workflow repository → **Settings** → **Secrets and variables** → **Actions**.
5. Add these four repository secrets:

| Secret | Value |
|---|---|
| `ASC_KEY_ID` | The key ID |
| `ASC_ISSUER_ID` | The issuer ID (above the key list) |
| `ASC_KEY_P8` | The full text of the `.p8` file |
| `ASC_TEAM_ID` | Your 10-character Apple team ID |

6. Make sure that the app record exists in App Store Connect, with the same bundle ID as the project.

The workflow sets the build number to the run number. The build number
increases each time.

**Caution:** Do TestFlight uploads from a private workflow repository. The upload logs of a public repository are public.

## 6. Faults

| Message | Cause | Remedy |
|---|---|---|
| GitHub refused the token | The token is wrong or expired. | Make a new token. |
| No `xcode.yml` in the repo | The workflow file is not in the workflow repository, or the token cannot see it. | Copy the file. Give the token access. |
| The token cannot start workflows | The token does not have **Actions: Read and write**. | Change the token permissions. |
| Stopped: private source in a public repository | Section 4. | Use a private workflow repository. |
| Scheme is not in this project | The scheme name is wrong, or the scheme is not shared. | Read the scheme list in the run summary. In Xcode, select **Manage Schemes** → **Shared**. |
| No .xcworkspace, .xcodeproj or Package.swift | The project folder is wrong. | Set **Project folder**. |
