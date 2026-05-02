# Product

## Register

product

## Users

Obsessive football fans aged 18-35. Competitive, WhatsApp-native, mobile-first. They open the app to prove they know more about football than their friends — solo grinding ELO, dueling friends, winning logo quizzes, surviving daily challenges. Sessions are quick and intense (2-10 minutes), often during commute, lunch break, or pre-match build-up. They watch fixtures every weekend and have strong opinions about who's overrated.

## Product Purpose

StepOver turns football knowledge into a sport. ELO-rated solo grinding, head-to-head duels, daily challenges, and logo quizzes give every quiz session real competitive stakes. Native iOS/Android via Capacitor; the Vercel companion site exists for marketing/companion surfaces only — every product feature ships native (IAP + AdMob, never Stripe or AdSense, never web-app monetization).

Success looks like:

- The user actually cares which ELO tier they're in (Iron / Bronze / Silver / Gold / Platinum / Diamond / Challenger) and feels it shift after a session.
- A duel result, win or loss, changes how the user feels about themselves as a fan, at least until the next match.
- Users who follow football seriously trust the interface enough that it never feels like a "trivia app" to them. It feels like a competitive game.

## Brand Personality

**Primary triad: Modern. Elegant. Prestigious.**

Supporting register, used in-game for score moments, reveals, duel results, ELO changes: **Competitive. Premium. Visceral.**

The chrome — navigation, lobbies, profile, idle screens — leans modern, elegant, and prestigious. Premium sports-broadcast surface, glass depth, restrained accent use, deliberate silence. The in-game register — question reveal, timer pressure, score animation, tier change — leans visceral and competitive. Adrenal, decisive, satisfying.

Voice and tone:

- Confident, never cute.
- Sport-literate, not academic. Talks like someone who watches every fixture, not like a textbook.
- Concise. Football fans don't read instructions.
- Never performatively edgy, never gamer-bro.

## Anti-references

What StepOver must not look or feel like:

- **Kahoot, Sporcle, classroom-quiz tools.** Primary-colored cartoony palettes, school-trivia energy, "fun for kids" framing. StepOver is for adult fans taking the sport seriously.
- **Esports / Twitch / RGB-gamer dashboards.** Neon-everything, "epic" overuse, dark UIs that wear gaming-cliché on their sleeve. StepOver borrows nothing from competitive PC gaming aesthetics.

## Design Principles

1. **Competitiveness drives every pixel.** Scores, streaks, ELO ratings, tier changes, and duel outcomes get prominent, satisfying visual treatment. The user should feel like an athlete, not a contestant.
2. **Speed is a feature.** Interactions feel faster than the user's reflexes. No loading spinner that isn't a skeleton. No transition that overstays its welcome.
3. **One accent, zero noise.** A single brand color does the heavy lifting. Hierarchy comes from depth, scale, and weight, not a rainbow of accents. The Pro/premium gold is a separate semantic role, never a second accent.
4. **Mobile-native, not web-adapted.** Every interaction pattern belongs on iOS/Android — gestures, safe areas, haptic-ready timing, generous touch targets. The companion website is marketing only and must never set product UX.
5. **Premium broadcast energy, not pub-quiz energy.** When in doubt, bias toward stadium-broadcast prestige (depth, glass, atmospheric imagery, deliberate silence) over casual, cartoony, or gamified-cute. The visual system is "Floodlit Arena" (see DESIGN.md), not "Apple Liquid Glass" and not "esports dashboard".

## Accessibility & Inclusion

Deferred until post-launch. The app is in active pre-launch development; formal WCAG 2.2 AA conformance, `prefers-reduced-motion` honoring, and color-blind-safe palette work happen after the native release ships. Common-sense baseline still applies during development (semantic HTML on the companion web, sufficient text contrast, no intentionally inaccessible patterns introduced), but explicit accessibility targets are not a current gate.
