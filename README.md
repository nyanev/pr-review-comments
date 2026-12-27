# PR Open Comments

A Chrome extension for GitHub pull requests. A floating **Open comments only** button hides everything except unresolved review threads, on both the **Conversation** and **Files changed** tabs. The button shows how many threads are open.

- **Conversation:** hides the PR description, commits, events, plain comments, resolved threads and review summaries. The reviews that still have open threads stay, with only those threads.
- **Files changed:** keeps every file but moves the ones with open threads to the top. Those are trimmed to the 3 lines above and below each open thread, and large ones that GitHub would show as "Load Diff" are loaded automatically. All other files follow in full, in GitHub's order. Resolved threads are hidden everywhere.

**Hide tests** (the second button) hides test files on Files changed, along with their file-tree entries, and review threads on test files on Conversation. It works on its own or together with the open-comments filter, which then leaves test-file threads out of the count. Test files are matched by path: test folders (`test/`, `tests/`, `__tests__/`, `spec/`, `e2e/`, `fixtures/`, ...) and names like `foo.test.ts`, `foo_test.go`, `test_foo.py`, `FooTest.java` and `*.snap`. To change what counts as a test, edit `TEST_FILE_PATTERNS` at the top of `content.js`.

**Lines without tests:** on a PR that changes test files, the line count in the PR header (`+2,297 −8 ■■■■□`) gets a second count next to it, such as `without tests +1,840 −8`. It's always shown, whether or not Hide tests is on. If GitHub leaves some files out of the page data (it can on very large PRs), the second count is left out rather than shown wrong.

Nothing is removed from the page. Turning the filter off brings everything back. The on/off state is remembered across PRs and tabs.

## Install

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose this folder.

After you change the code, click the reload icon on the extension's card, then reload the GitHub tab.

## Use

Open any `github.com/<owner>/<repo>/pull/<n>` page. Click **Open comments only** at the bottom right, or press **Alt+Shift+O** (ignored while typing in a text box). Click **Hide tests** next to it to hide test files. Both settings are remembered.

## Limits

- **Outdated threads** (comments on code that has since changed) appear only on the Conversation tab. GitHub doesn't show them in the Files changed diff, so they can't appear there.
- On very long Conversation timelines, GitHub hides the middle behind **Load more…**. Threads in that hidden part aren't counted until you load them. The Load more button stays visible while the filter is on.
- The extension relies on GitHub's markup, which changes from time to time. Every selector is in the `SEL` object at the top of `content.js`, so that's the place to fix it if it breaks.

## How it works

`content.js` runs on github.com, re-runs whenever the page changes (GitHub navigates and loads diffs without full page loads), and marks elements with `data-proc="hide"` or `data-proc="keep"`. `content.css` hides the `hide` elements only while `<html>` has the `proc-active` class.

The Files changed list is virtualized: files off screen are empty placeholders. To know which files have open threads, the extension reads the thread map GitHub embeds in the page (fetching the page's HTML again after a client-side navigation). What is rendered on screen takes priority, so resolving a thread hides it right away.
