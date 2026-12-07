/**
 * Keeps the iPhone app's PrivacyInfo.xcprivacy out of the Apple Watch target.
 *
 * React Native's privacy-manifest aggregation (`react_native_post_install` in the Podfile) adds the
 * phone's ios/SimpleSwing/PrivacyInfo.xcprivacy to every target whose product type is a plain
 * application. @bacons/apple-targets makes the watch app a single-target watchOS app, which is one,
 * and its own targets/watch/PrivacyInfo.xcprivacy comes in through a synchronized folder that RN's
 * "already has one" check can't see. Xcode then fails with
 * "Multiple commands produce .../SimpleSwingWatch.app/PrivacyInfo.xcprivacy".
 *
 * The aggregation stays on (the phone's manifest needs the pods' required-reason APIs); this appends
 * a step after it that removes the phone's manifest from every watchOS target.
 */
const { withPodfile } = require('expo/config-plugins');

const MARKER = '# @simple-swing watch-privacy-fix';
const SNIPPET = `
    ${MARKER}: keep the phone's PrivacyInfo.xcprivacy out of the watch target (plugins/with-watch-privacy-fix.js)
    installer.aggregate_targets.map(&:user_project).uniq.each do |project|
      changed = false
      project.native_targets.select { |t| t.platform_name == :watchos }.each do |target|
        phase = target.resources_build_phase
        phase.files.select { |f| f.file_ref&.path.to_s.end_with?('SimpleSwing/PrivacyInfo.xcprivacy') }.each do |f|
          phase.remove_build_file(f)
          changed = true
        end
      end
      project.save if changed
    end`;

module.exports = function withWatchPrivacyFix(config) {
  return withPodfile(config, (cfg) => {
    const podfile = cfg.modResults.contents;
    if (podfile.includes(MARKER)) return cfg;
    const call = /(\n\s*react_native_post_install\([\s\S]*?\n\s*\)\n)/;
    if (!call.test(podfile)) {
      throw new Error('with-watch-privacy-fix: react_native_post_install(...) not found in the Podfile');
    }
    cfg.modResults.contents = podfile.replace(call, `$1${SNIPPET}\n`);
    return cfg;
  });
};
