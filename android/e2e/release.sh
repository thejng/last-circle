#!/bin/bash
# Opens the minified release build on the emulator and checks that it starts and shows the live site.
set -e
OUT=android/e2e/out; mkdir -p $OUT
adb uninstall com.lastcircle.app || true
adb install "$1"
adb logcat -c
# Start without internet: the app must connect by itself once it is back.
adb shell svc wifi disable; adb shell svc data disable; sleep 3
adb shell am start -W -a android.intent.action.VIEW -d "https://hide-and-seek-cxf9.onrender.com/?room=123456" com.lastcircle.app
sleep 8
adb exec-out screencap -p > $OUT/7-offline.png
adb shell svc wifi enable; adb shell svc data enable
sleep 40
adb exec-out screencap -p > $OUT/7-release.png
adb logcat -d > $OUT/release-logcat.txt
adb shell pidof com.lastcircle.app
! grep -q "FATAL EXCEPTION" $OUT/release-logcat.txt
