(function initMotionChoreography() {
  const prefersReduced =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const progressBar = document.getElementById('scrollProgress');
  const timelineEl = document.querySelector('.exp-p1-timeline');

  /* =========================================================
     1. شريط التقدم + تمدد العمود الفقري للخط الزمني بالتمرير
  ========================================================= */
  let ticking = false;

  function updateScrollDrivenEffects() {
    ticking = false;

    if (progressBar) {
      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      const progress = docHeight > 0 ? Math.min(Math.max(window.scrollY / docHeight, 0), 1) : 0;
      progressBar.style.transform = `scaleX(${progress})`;
    }

    if (timelineEl && !prefersReduced && !document.body.classList.contains('plain-ats-mode')) {
      const rect = timelineEl.getBoundingClientRect();
      const vh = window.innerHeight;
      // يبدأ الامتداد عندما يدخل رأس الخط الزمني ثلثي الشاشة الأسفل، ويكتمل عند اقتراب نهايته من المنتصف
      const startY = vh * 0.78;
      const endY = vh * 0.35;
      const traveled = startY - rect.top;
      const totalDistance = Math.max(rect.height + (startY - endY) - vh * 0.12, 1);
      const ratio = Math.min(Math.max(traveled / totalDistance, 0.04), 1);
      timelineEl.style.setProperty('--spine-progress', ratio.toFixed(4));
    }
  }

  function onScrollOrResize() {
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(updateScrollDrivenEffects);
    }
  }

  window.addEventListener('scroll', onScrollOrResize, { passive: true });
  window.addEventListener('resize', onScrollOrResize, { passive: true });
  updateScrollDrivenEffects();

  if (prefersReduced || !('IntersectionObserver' in window)) {
    return;
  }

  document.documentElement.classList.add('anim-ready');

  /* =========================================================
     2. تجهيز العناصر الفردية وتوزيع التأخيرات الدلالية
  ========================================================= */
  // تغليف نص عنوان كل قسم بـ span لتحريك المسح والعنوان بشكل مستقل عن الخط السفلي
  document.querySelectorAll('.section-title').forEach((titleEl) => {
    const nodes = Array.from(titleEl.childNodes);
    const labelSpan = document.createElement('span');
    labelSpan.className = 'section-title-label';
    nodes.forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE && node.textContent.trim().length > 0) {
        labelSpan.textContent = node.textContent.trim();
        titleEl.replaceChild(labelSpan, node);
      }
    });
  });

  // تأخيرات الترويسة عند الفتح (Hero Cascade)
  const linkCards = document.querySelectorAll('.links-p1-card');
  linkCards.forEach((el, idx) => {
    el.style.setProperty('--motion-delay', `${160 + idx * 65}ms`);
  });

  // تأخيرات البطاقات الشبكية داخل كل شبكة (Spatial Stagger)
  document.querySelectorAll('.grid-3, .cert-p1-grid, .edu-grid, .skills-grid').forEach((grid) => {
    const items = grid.querySelectorAll('.sub-box, .cert-p1-card, .edu-box, .skill-group');
    items.forEach((item, idx) => {
      item.style.setProperty('--motion-delay', `${(idx % 3) * 90}ms`);
    });
  });

  // تأخيرات سريعة متتالية للوسوم داخل كل بطاقة (Rapid Ripple Cascade)
  document.querySelectorAll('.exp-p1-item, .skill-group').forEach((container) => {
    const tags = container.querySelectorAll('.tag');
    tags.forEach((tag, idx) => {
      tag.style.setProperty('--tag-delay', `${140 + idx * 38}ms`);
    });
  });

  // وسم الفقرات العامة ورؤوس الدور وشريط اللغات وروابط المزيد
  document
    .querySelectorAll('.card > p, .role-header, .lang-bar, .section-more-note')
    .forEach((el) => {
      el.classList.add('motion-fade-up');
    });

  /* =========================================================
     3. المراقبة الدقيقة لكل عنصر مستقل (Granular Triggers)
        لا يبدأ التحريك إلا بعد دخول العنصر نطاق التركيز المريح
  ========================================================= */
  const trackedTargets = document.querySelectorAll(
    '.section-title, .motion-fade-up, .sub-box, .exp-p1-item, .cert-p1-card, .edu-box, .skill-group'
  );

  function revealElement(el) {
    el.classList.add('is-inview');
    const ownDelay = parseInt(el.style.getPropertyValue('--motion-delay') || '0', 10);
    const maxTagDelay = el.querySelectorAll('.tag').length * 38 + 160;
    const totalWait = Math.max(ownDelay + 700, maxTagDelay + 450);

    setTimeout(() => {
      el.classList.add('anim-done');
    }, totalWait);
  }

  // إظهار الترويسة فور الفتح بتسلسل مريح
  const headerCard = document.querySelector('.header-card');
  if (headerCard) {
    requestAnimationFrame(() => {
      headerCard.classList.add('is-inview');
      linkCards.forEach((card, idx) => {
        card.classList.add('is-inview');
        setTimeout(() => card.classList.add('anim-done'), 160 + idx * 65 + 520);
      });
    });
  }

  // مراقب للعناصر العادية بنسبة ظهور مريحة وقياسية (تبعد 6% فقط عن الحافة السفلية)
  const focalObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          revealElement(entry.target);
          focalObserver.unobserve(entry.target);
        }
      });
    },
    {
      threshold: 0.08,
      rootMargin: '0px 0px -6% 0px'
    }
  );

  trackedTargets.forEach((el) => {
    focalObserver.observe(el);
  });

  // فحص أمان مباشر أثناء التمرير وتغيير الحجم لضمان عدم بقاء أي بطاقة مخفية قرب نهاية الصفحة
  function revealRemainingVisibleOrNearBottom() {
    const vh = window.innerHeight;
    const nearBottom = vh + window.scrollY >= document.documentElement.scrollHeight - 100;

    trackedTargets.forEach((el) => {
      if (el.classList.contains('is-inview')) return;
      const rect = el.getBoundingClientRect();
      const enteredViewport = rect.top < vh * 0.96 && rect.bottom > 0;
      const passedAbove = rect.bottom <= 0;

      if (nearBottom || passedAbove || (enteredViewport && rect.height > vh * 0.55)) {
        revealElement(el);
        focalObserver.unobserve(el);
      }
    });
  }

  window.addEventListener('scroll', revealRemainingVisibleOrNearBottom, { passive: true });
  window.addEventListener('resize', revealRemainingVisibleOrNearBottom, { passive: true });
  window.addEventListener('load', revealRemainingVisibleOrNearBottom);
  revealRemainingVisibleOrNearBottom();

  // عند الطباعة نكشف كافة العناصر فوراً
  window.addEventListener('beforeprint', () => {
    if (headerCard) headerCard.classList.add('is-inview');
    linkCards.forEach((card) => card.classList.add('is-inview'));
    trackedTargets.forEach((el) => el.classList.add('is-inview'));
  });
})();