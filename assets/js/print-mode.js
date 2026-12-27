(function () {
  const toggleBtn = document.getElementById('toggleBtn');
  let tempPlainForPrint = false;

  function updateToggleText() {
    if (!toggleBtn) return;
    const isPlain = document.body.classList.contains('plain-ats-mode');
    toggleBtn.textContent = isPlain ? 'العودة للتصميم' : 'معاينة النسخة القياسية';
  }

  window.togglePlainMode = function () {
    document.body.classList.toggle('plain-ats-mode');
    updateToggleText();
  };

  window.printPlainATS = function () {
    if (!document.body.classList.contains('plain-ats-mode')) {
      document.body.classList.add('plain-ats-mode');
      tempPlainForPrint = true;
      updateToggleText();
    }
    setTimeout(() => {
      window.print();
    }, 100);
  };

  window.printStyled = function () {
    if (document.body.classList.contains('plain-ats-mode')) {
      document.body.classList.remove('plain-ats-mode');
      updateToggleText();
    }
    tempPlainForPrint = false;
    setTimeout(() => {
      window.print();
    }, 100);
  };

  window.addEventListener('afterprint', () => {
    if (tempPlainForPrint) {
      document.body.classList.remove('plain-ats-mode');
      tempPlainForPrint = false;
      updateToggleText();
    }
  });
})();