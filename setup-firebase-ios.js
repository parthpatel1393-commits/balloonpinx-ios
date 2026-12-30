// Firebase Analytics for a Capacitor iOS project that uses Swift Package Manager (ios/App/CapApp-SPM, NO Podfile).
// Run from the project root (the folder that has package.json and the "ios" folder):
//
//     node setup-firebase-ios.js
//
// IMPORTANT: "npx cap sync ios" rewrites ios/App/CapApp-SPM/Package.swift and removes Firebase from it.
// So always run this script AFTER "npx cap sync ios" (on Codemagic too, before the build step).
// Safe to run again and again - it skips anything that is already done.
// Optional:  BUILD_NUMBER=12 node setup-firebase-ios.js   (Codemagic sets BUILD_NUMBER by itself)
//
//   1. ios/App/CapApp-SPM/Package.swift   -> firebase-ios-sdk (FirebaseCore + FirebaseAnalytics)
//   2. ios/App/App/AppDelegate.swift      -> import FirebaseCore + FirebaseApp.configure()
//   3. ios/App/App.xcodeproj              -> GoogleService-Info.plist in the App target's Resources
//   4. ios/App/App.xcodeproj              -> MARKETING_VERSION 1.0.2, CURRENT_PROJECT_VERSION +1
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VERSION = '1.0.2';
const APP = path.join('ios', 'App', 'App');
const PLIST = path.join(APP, 'GoogleService-Info.plist');
const PACKAGE = path.join('ios', 'App', 'CapApp-SPM', 'Package.swift');
const DELEGATE = path.join(APP, 'AppDelegate.swift');
const PBX = path.join('ios', 'App', 'App.xcodeproj', 'project.pbxproj');

const log = (t) => console.log(t);
const fail = (t) => { console.error('ERROR  ' + t); process.exit(1); };
const read = (f) => fs.readFileSync(f, 'utf8');

for (const f of [PACKAGE, DELEGATE, PBX]) if (!fs.existsSync(f)) fail(f + ' not found. Run this from the project root, after "npx cap add ios" / "npx cap sync ios".');
if (!fs.existsSync(PLIST)) fail(PLIST + ' not found. Put GoogleService-Info.plist inside ios/App/App/ (and make sure it is not in .gitignore).');

/* ---------- check GoogleService-Info.plist ---------- */
const gs = read(PLIST);
let pbx = read(PBX);
const gsBundle = (gs.match(/<key>BUNDLE_ID<\/key>\s*<string>([^<]+)<\/string>/) || [])[1];
const appBundle = (pbx.match(/PRODUCT_BUNDLE_IDENTIFIER = "?([^";\s]+)"?;/) || [])[1];
if (gsBundle && appBundle && gsBundle !== appBundle)
  fail('Bundle id mismatch: GoogleService-Info.plist has "' + gsBundle + '" but the Xcode project has "' + appBundle + '". Download the plist for the right iOS app in Firebase.');
if (!/<key>IS_ANALYTICS_ENABLED<\/key>\s*<true\/>/.test(gs))
  log('WARN   IS_ANALYTICS_ENABLED is not true in GoogleService-Info.plist - turn on Google Analytics in the Firebase project and download the plist again, or first_open will not be sent.');
log('OK     GoogleService-Info.plist found (bundle id ' + (gsBundle || '?') + ')');

/* ---------- 1. Package.swift ---------- */
let pk = read(PACKAGE);
if (/firebase-ios-sdk/.test(pk)) log('--     Package.swift already has firebase-ios-sdk');
else {
  // Firebase 12 needs iOS 15; on iOS 13/14 targets stay on Firebase 11
  const plat = parseInt((pk.match(/\.iOS\(\s*\.v(\d+)\s*\)/) || [])[1] || '0', 10);
  const from = plat >= 15 ? '12.0.0' : '11.0.0';
  const pkgLine = '        .package(url: "https://github.com/firebase/firebase-ios-sdk.git", from: "' + from + '"),\n';
  const prodLines = '                .product(name: "FirebaseCore", package: "firebase-ios-sdk"),\n' +
                    '                .product(name: "FirebaseAnalytics", package: "firebase-ios-sdk"),\n';
  const re = /dependencies:\s*\[[ \t]*\n/g;
  const hits = [...pk.matchAll(re)];
  if (hits.length < 2) fail('Package.swift has an unexpected layout - could not find both "dependencies: [" lists. Send me ios/App/CapApp-SPM/Package.swift and I will adjust the script.');
  const second = hits[1], first = hits[0];
  // insert into the target list first (later in the file) so the earlier offset stays valid
  pk = pk.slice(0, second.index + second[0].length) + prodLines + pk.slice(second.index + second[0].length);
  pk = pk.slice(0, first.index + first[0].length) + pkgLine + pk.slice(first.index + first[0].length);
  fs.writeFileSync(PACKAGE, pk);
  log('OK     Package.swift: firebase-ios-sdk ' + from + ' (FirebaseCore + FirebaseAnalytics)');
}

/* ---------- 2. AppDelegate.swift ---------- */
let ad = read(DELEGATE);
if (/FirebaseApp\.configure\(\)/.test(ad)) log('--     AppDelegate already configures Firebase');
else {
  if (!/import FirebaseCore/.test(ad)) {
    if (/import Capacitor/.test(ad)) ad = ad.replace(/import Capacitor[ \t]*\r?\n/, 'import Capacitor\nimport FirebaseCore\n');
    else ad = ad.replace(/import UIKit[ \t]*\r?\n/, 'import UIKit\nimport FirebaseCore\n');
  }
  const re = /(func application\(\s*_ application: UIApplication,\s*didFinishLaunchingWithOptions[^{]*\{\s*\n)/;
  if (!re.test(ad)) fail('Could not find didFinishLaunchingWithOptions in AppDelegate.swift. Send me the file and I will adjust the script.');
  ad = ad.replace(re, '$1        // Firebase Analytics (sends first_open for Google Ads conversion tracking)\n' +
    '        if Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil {\n' +
    '            FirebaseApp.configure()\n        }\n');
  fs.writeFileSync(DELEGATE, ad);
  log('OK     AppDelegate.swift: import FirebaseCore + FirebaseApp.configure()');
}

/* ---------- 3. plist in the Xcode target ---------- */
const id = (s) => crypto.createHash('md5').update('balloonpinx-firebase-' + s).digest('hex').slice(0, 24).toUpperCase();
if (/GoogleService-Info\.plist in Resources/.test(pbx)) log('--     GoogleService-Info.plist is already in the Xcode target');
else {
  const adRef = (pbx.match(/([0-9A-F]{24}) \/\* AppDelegate\.swift \*\/ = \{isa = PBXFileReference/) || [])[1];
  if (!adRef && /PBXFileSystemSynchronizedRootGroup/.test(pbx))
    log('--     This Xcode project includes every file of the App folder by itself - the plist is picked up automatically');
  else {
    if (!adRef) fail('AppDelegate.swift reference not found in project.pbxproj');
    const refId = id('ref'), buildId = id('build');
    pbx = pbx.replace('/* Begin PBXFileReference section */\n',
      '/* Begin PBXFileReference section */\n\t\t' + refId + ' /* GoogleService-Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = "GoogleService-Info.plist"; sourceTree = "<group>"; };\n');
    pbx = pbx.replace('/* Begin PBXBuildFile section */\n',
      '/* Begin PBXBuildFile section */\n\t\t' + buildId + ' /* GoogleService-Info.plist in Resources */ = {isa = PBXBuildFile; fileRef = ' + refId + ' /* GoogleService-Info.plist */; };\n');
    const gre = new RegExp('(children = \\((?:(?!\\);)[\\s\\S])*?' + adRef + ' \\/\\* AppDelegate\\.swift \\*\\/,\\n)');
    if (!gre.test(pbx)) fail('App group not found in project.pbxproj');
    pbx = pbx.replace(gre, '$1\t\t\t\t' + refId + ' /* GoogleService-Info.plist */,\n');
    const phases = pbx.match(/\/\* Begin PBXResourcesBuildPhase section \*\/[\s\S]*?\/\* End PBXResourcesBuildPhase section \*\//);
    if (!phases) fail('Resources build phase not found in project.pbxproj');
    pbx = pbx.replace(phases[0], phases[0].replace(/(files = \(\n)/, '$1\t\t\t\t' + buildId + ' /* GoogleService-Info.plist in Resources */,\n'));
    log('OK     Xcode: GoogleService-Info.plist added to the App target (Copy Bundle Resources)');
  }
}

/* ---------- 4. version + build number ---------- */
const builds = [...pbx.matchAll(/CURRENT_PROJECT_VERSION = "?(\d+)"?;/g)].map((m) => +m[1]);
const cur = builds.length ? Math.max(...builds) : 0;
const envB = parseInt(process.env.BUILD_NUMBER || '', 10);
const already = new RegExp('MARKETING_VERSION = ' + VERSION.replace(/\./g, '\\.') + ';').test(pbx);
// first run for this version: +1. Later runs keep the number (running twice is harmless). BUILD_NUMBER always wins.
const next = envB > 0 ? envB : already ? cur : cur + 1;
pbx = pbx.replace(/MARKETING_VERSION = [^;]+;/g, 'MARKETING_VERSION = ' + VERSION + ';');
if (builds.length) pbx = pbx.replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, 'CURRENT_PROJECT_VERSION = ' + next + ';');
else log('WARN   CURRENT_PROJECT_VERSION not found in project.pbxproj - set the build number in Xcode / Codemagic.');
fs.writeFileSync(PBX, pbx);
log('OK     Version ' + VERSION + ', build number ' + cur + ' -> ' + next);
if (fs.existsSync(path.join('ios', 'App', 'Podfile'))) log('NOTE   A Podfile exists too - this script only sets up Swift Package Manager, it did not touch the Podfile.');
log('\nDone. Commit ios/App/CapApp-SPM/Package.swift, AppDelegate.swift and project.pbxproj, then build.');
