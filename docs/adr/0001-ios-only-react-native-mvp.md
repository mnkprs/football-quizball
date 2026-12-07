---
status: accepted
---

# Replace the Angular/Capacitor client with a cut-down, iOS-only React Native app

The Angular/Capacitor client grew to eleven game modes and three monetization layers while the product had 3 active players in 30 days (2026-12-05), and one person could no longer maintain it. We decided on 2026-12-05 to rebuild the client as a smaller React Native (Expo) app for iOS 26 and later in `mobile/`, shipped as an update to the existing App Store listing, and to judge it by one number: the day-2 return rate of the first 100 installs.

## What is in and what is deliberately out

- **Modes:** Logo Quiz, Solo (multiple choice) and Daily. Duels, the online and local two-player games, Battle Royale, Blitz, Mayhem, News, the event quizzes and both hardcore variants are not ported.
- **Money:** Stepover Points stay, sold in packs and spent on Powers, Streak Saver and Streak Freeze. Pro is removed from the new app, because nobody had paid for it. Rewarded ads are left out of the first version.
- **Progression shown:** Stepover Points and the weekly Score. XP, levels, ELO and achievements are hidden and return through later app updates, not remote flags.
- **Accounts:** Guest first, then Apple or Google sign-in. No email sign-in, English only.
- **Backend:** NestJS and Supabase stay as they are, and the app calls a subset of the endpoints. The one planned backend change is opening the full crest pool to everyone. Unused backend modules are deleted only after the new app is live.
- **Look:** The content follows Night Match in its older skin, as set out in `mobile/DESIGN.md`: a floodlit stadium at night with condensed italic sports type, made for football fans aged 15 to 30. The tab bar and sheets stay Apple's system components, and the name and the app icon stay.
- **Other platforms:** Android is unpublished at cutover. The Angular web deployment stays up, frozen, because it hosts the legal pages and the admin.

## Considered options

- **Port the whole product.** Rejected: it carries every mode's maintenance cost over to a product whose usage data shows play in three modes.
- **Drop Stepover Points and keep only a Pro subscription.** Rejected by the owner: revenue is meant to come from Powers and streak protection. The closest precedent is the paid continue at the moment of loss in casual puzzle games; streak apps that earn mostly from subscriptions are the counter-evidence.
- **Keep supporting Android and iOS below 26.** Rejected: one platform and one look is the point of the rewrite.

## Consequences

- An update cannot remove a device family Apple already lists, so the new app keeps iPad support even though it is designed for iPhone.
- Players on iOS versions below 26 stay on the last Capacitor build, which keeps working only while the backend modules it calls exist.
- Guest play needs anonymous sign-ins and manual identity linking enabled in Supabase Auth.
