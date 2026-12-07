# SimpleSwing roadmap to launch

_Written 2026-12-07, after the first iPad run. Decision so far: **option 1**, a free app with a one-time
"Pro" unlock (`pro_lifetime`, £14.99 / $19.99, £9.99 launch price for the first 4 weeks), free tier of 3
auto-saves per range session (`docs/PLAN.md`). Store steps in detail: [`release/checklist.md`](release/checklist.md).
Current state and device findings: [`STATUS.md`](STATUS.md)._

## Suggested order

1. **You, this week:** open both store accounts (section 3) and start recruiting 14–15 testers.
2. **In parallel, code:** build the paywall and purchase flow (section 1), and work through the device tests
   (section 2) with the phone and iPad plugged into the Mac.
3. **When the Play account is ready:** start the 14-day closed test, and TestFlight for iOS. Testers get updates
   during the test, so it can start before the paywall is finished.
4. **Then:** production on both stores at the £9.99 launch price.

**Shortcut to consider:** ship 1.0 free with everything unlocked, which takes the paywall off the critical path.
Adding the paywall later usually means existing users keep everything free.

---

## 1. Code: paywall and purchase (about a week)

The free-tier counting exists and is tested (`src/lib/trigger-quota.ts`), but nothing enforces it and there's
nothing to buy yet: today everyone gets everything.

- [ ] Paywall screen: what Pro includes, the price, Buy and Restore Purchases.
- [ ] Purchase flow on both stores with `expo-iap`: one non-consumable product, `pro_lifetime`, with the
      entitlement cached on the device so it works offline.
- [ ] Enforce the free tier:
  - [ ] Auto-saves (impact sound, watch) stop after 3 per session (`setAutoTrigger(false)`); a session resets
        after 2 h idle. SAVE and volume buttons always stay free.
  - [ ] Pro only: frame stepping, ⅛ speed, angle and plane tools, Photos export. Basic playback and line
        drawing stay free.
- [ ] Tests for the gating and the entitlement cache.
- [ ] Update the privacy policy (`site/privacy.html` "Purchases" paragraph), Data safety (Play), App Privacy
      (Apple) and the App Review notes (how to reach the paywall, Restore Purchases).
- [ ] Needs the store accounts first: `pro_lifetime` must exist in App Store Connect and Play Console before
      purchases can be tested (sandbox / licence testers).

**Later, optional:** a 7-day Pro trial on first install. iOS: a free (£0) non-consumable named like
"7-day Pro trial", tied to the Apple account. Android: no store support for trials of one-time products, so the
app tracks it on the device (a reinstall resets it). Decide once we see how many people hit the free limit.

## 2. Device testing still open

Core recording is in good shape: iPad clips measure clean (every frame at 120 fps, continuous audio), and Android
was field-tested earlier. Not yet run:

- [ ] **iPad rotation fix:** start the app in landscape (preview upright straight away), turn 180° (stays
      upright), save a swing each way, then portrait. Clips get checked on the Mac.
- [ ] **iPhone:** different camera, microphones, and the portrait-locked layout. Check impact sensitivity (iOS
      now defaults to High) and frame continuity at 120 and 240 fps.
- [ ] **Two devices (second camera):** a swing saved on both, the angle transferred (`.b.mp4` / `.b.json`), lined
      up in review (film one clap from both: the clap frame should match). The iPad and the HONOR phone can both
      be plugged into the Mac, so both logs can be watched.
- [ ] **Apple Watch app** (needs the paid Apple account and a watch) and **Wear OS app** on real watches.
- [ ] **Interruptions:** a phone or FaceTime call mid-session, switching apps and back.
- [ ] **Heat:** about 10 minutes at 240 fps; watch for the automatic frame-rate drop.
- [ ] **Android check of the 2026-12-07 shared changes:** deleting with a filter on, Compare (mixed button /
      impact saves), notes and settings saving, the pairing-code fix.
- [ ] **Save to Photos and Share** on real clips, both platforms (Android 13+ and 10–12).
- [ ] One-off frame loss seen on the iPad (15 frames in one 5 s window, `OutOfBuffers`): check whether it shows
      up inside saved clips; if so, hand frames to the encoder sooner.

## 3. Store setup (you)

### Google Play (start first: the closed test takes at least 14 days)
- [ ] Play Console personal account (US$25 one-off), identity verification, contact email and phone.
- [ ] Recruit 14–15 testers (Google accounts on Android phones); 12 must stay opted in for 14 days in a row.
- [ ] Upload key: create the keystore for `plugins/with-release-signing.js`, and back it up safely.
- [ ] Closed testing track with the signed AAB (`./gradlew bundleRelease`).
- [ ] Store listing (draft in `release/store-listing.md`), screenshots, content rating (IARC), Data safety
      (`release/privacy-declarations.md`), privacy policy URL (`site/` on GitHub Pages).
- [ ] Apply for production after the 14 days; staged rollout 10% → 50% → 100%.

### Apple App Store
- [ ] Apple Developer Program (US$99/yr, individual; approval usually 1–2 days).
- [ ] Register the bundle id and the watch app id; full signing (the watch app needs it).
- [ ] TestFlight build (EAS or Xcode on the Mac) for the same testers.
- [ ] App Store listing, screenshots (iPhone and iPad), App Privacy, review notes, export compliance (already
      `ITSAppUsesNonExemptEncryption: false`).
- [ ] Submit; phased release over 7 days.

### Both
- [ ] Decide the app id (`app.simpleswing`), which is permanent once uploaded (checklist B.4).
- [ ] Wear OS: decide whether the watch asks for notification permission on Android 13+.
- [ ] Host the privacy policy and support pages (`site/`).
- [ ] Schedule the £9.99 launch price for 4 weeks, then £14.99.
