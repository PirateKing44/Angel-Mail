#!/bin/bash
# The row swipes are locked (2026-10-27, after swipe right was lost three times): left = Done,
# right = Unsubscribe on any mail from someone else. Runs before every build (project.yml) and in
# `npm test` (test/swipes.test.ts), so a change that drops either swipe fails loudly instead of
# reaching the owner's iPhone. To change a swipe on purpose, get the owner's yes first, then update this check.
set -u
cd "$(dirname "$0")/.."
fail=0
need() { # file, fixed string, what it guards
  if ! grep -qF -- "$2" "$1"; then
    echo "error: $1: missing \`$2\` ($3). Swipe right = Unsubscribe and swipe left = Done are locked; see the header of ios/scripts/check-swipes.sh."
    fail=1
  fi
}
forbid() {
  if grep -qF -- "$2" "$1"; then
    echo "error: $1: found \`$2\` ($3). See the header of ios/scripts/check-swipes.sh."
    fail=1
  fi
}
V=SterlingMail/Views
need "$V/InboxScreen.swift" ".rowSwipes(left: leftSwipe(t), right: rightSwipe(t))" "every row gets both swipes"
need "$V/InboxScreen.swift" 'RowSwipe(title: "Done"' "swipe left marks Done"
need "$V/InboxScreen.swift" 'RowSwipe(title: "Unsubscribe"' "swipe right unsubscribes"
need "$V/InboxScreen.swift" "mail.move(t, .unsubscribe)" "swipe right unsubscribes"
need "$V/InboxScreen.swift" "guard t.canUnsubscribe, mail.folder != .unsubscribed" "swipe right on any mail from someone else, not only mail with a List-Unsubscribe header"
need "SterlingMail/API/Models.swift" 'var canUnsubscribe: Bool { draftId == nil && participants.contains { $0.name != "me" } }' "who can be unsubscribed from"
forbid "$V/InboxScreen.swift" ".swipeActions(" "List's own swipes fight the custom pan; both sides live in SwipeToAct.swift"
need "$V/SwipeToAct.swift" "shouldBeRequiredToFailBy" "iOS 26.6's back swipe otherwise takes every rightward drag"
need "$V/SwipeToAct.swift" "shouldRecognizeSimultaneouslyWith" "iOS 26.6's back swipe otherwise takes every rightward drag"
exit $fail
