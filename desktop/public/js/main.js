// Ghost viewer: start-up.
'use strict';

(function boot() {
  migrateFromNeonJump();
  initHome();
  view.init();
  connectScreen.init();
  addServingComputer();
  showHome();
  connectAtStart();
  // Nothing on screen may be dragged or selected by accident.
  document.addEventListener('dragstart', (e) => { if (e.target && e.target.tagName === 'IMG') e.preventDefault(); });
  // iPhones zoom the page on double-tap and pinch outside the picture: keep the app still.
  document.addEventListener('gesturestart', (e) => { if (!document.body.classList.contains('in-session')) e.preventDefault(); });
  if (IS_TOUCH_DEVICE) document.documentElement.classList.add('touch-device');
  if (IS_STANDALONE || IS_CAPACITOR) document.documentElement.classList.add('standalone');
})();
