# Xcode Cloud Bench

Runs Xcode on a GitHub-hosted Mac: build, test, archive, or sign and upload to
TestFlight. You do not need a Mac.

There used to be a control page at `/xcode/` that drove this from the browser.
It has been removed, and these notes moved here beside the workflow — the site
is built by Jekyll, which renders a directory's `README.md` as that
directory's page, so a README left in `xcode/` would have quietly become the
new `/xcode/` page.

The workflow itself is unchanged and is started from the **Actions** tab. It
was always a `workflow_dispatch`, so the page was a front end, never a
requirement.

| Part | File | Function |
|---|---|---|
| Workflow | `.github/workflows/xcode.yml` | Runs on a `macos-26` runner. Builds, tests, archives or uploads to TestFlight. |
| Sample project | `xcode/sample/` (in the repository, not served) | A small SwiftUI app with tests, to point the workflow at when trying it out. |

## Running it

1. Open the repository's **Actions** tab and choose **Xcode** in the sidebar.
2. Select **Run workflow**.
3. Fill in the inputs and run it. Every one has a default, so the quickest
   first run is to set **action** to `test`, leave **repo** empty, and set
   **path** to `xcode/sample`.

The inputs:

| Input | Meaning |
|---|---|
| `action` | `build`, `test`, `archive` or `testflight`. |
| `repo` | Source repository as `owner/name`. Empty builds this repository. |
| `ref` | Branch, tag or commit. Empty uses the default branch. |
| `path` | Folder in the repository holding the project. |
| `scheme` | Empty uses the first scheme Xcode reports. |
| `platform` | Target platform. |
| `xcode` | Xcode version. |

If the folder has a `project.yml` and no `.xcodeproj`, XcodeGen is installed and
run first. A `Package.swift` with neither is built with Swift Package Manager.

Results arrive as workflow artifacts: a zipped `.app` for `build`, test results
for `test`, an unsigned `.ipa` or `.app` for `archive`.

## TestFlight

`testflight` signs in the cloud and uploads to App Store Connect. It needs four
repository secrets, under Settings → Secrets and variables → Actions:

| Secret | Where it comes from |
|---|---|
| `ASC_KEY_ID` | App Store Connect → Users and Access → Integrations → App Store Connect API |
| `ASC_ISSUER_ID` | the same page |
| `ASC_PRIVATE_KEY` | the `.p8` file that page gives you, pasted whole |
| `ASC_APP_ID` | the app's Apple ID, from its App Store Connect page |

## A private source repository

This repository is public, so its Actions logs and artifacts are public too.
The workflow refuses to build a private repository here for that reason. To
build one, copy `.github/workflows/xcode.yml` into that private repository and
run it from its own Actions tab.
