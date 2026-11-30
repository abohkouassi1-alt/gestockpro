import React, { useEffect, useRef } from 'react';

/* ==========================================================================
   BLOC DE CONFIGURATION CENTRALISÉ (Couleurs, vitesse, particules, parallaxe)
   ========================================================================== */
const DECO_CONFIG = {
  colors: {
    sky: '#5BB8FF',
    skyLight: '#A8DCFF',
    skyDeep: '#2F8FE8',
    skyInk: '#1B4F8A',
    cloud: '#F7FBFF',
    amberRed: '#E8492B',
    amberGlow: '#FF9A3C',
  },
  particles: {
    desktopCount: 64,
    tabletCount: 42,
    mobileCount: 24,
    minSpeed: 8,
    maxSpeed: 24,
    trailLength: 7,
    twinkleSpeed: 1.4,
    blurGlowScale: 3.4,
  },
  parallax: {
    maxOffsetPx: 22,
    lerpFactor: 0.055,
    particleInfluence: 18,
  },
  grain: {
    size: 140,
    alpha: 26,
  },
};

interface ParticleProfile {
  key: 'skyDeep' | 'skyInk' | 'cloudHalo' | 'amberAccent';
  trailColor: string;
  radius: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  driftAmp: number;
  driftFreq: number;
  phase: number;
  twinklePhase: number;
  baseAlpha: number;
  depth: number;
  profile: ParticleProfile;
  trail: Array<{ x: number; y: number }>;
}

function createGlowSprite({
  coreColor,
  haloInner,
  haloOuter,
  size = 64,
}: {
  coreColor: string;
  haloInner: string;
  haloOuter: string;
  size?: number;
}): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const oCtx = off.getContext('2d');
  if (!oCtx) return off;

  const c = size / 2;
  const grad = oCtx.createRadialGradient(c, c, 0, c, c, c);
  grad.addColorStop(0, haloInner);
  grad.addColorStop(0.42, haloOuter);
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  oCtx.fillStyle = grad;
  oCtx.beginPath();
  oCtx.arc(c, c, c, 0, Math.PI * 2);
  oCtx.fill();

  oCtx.fillStyle = coreColor;
  oCtx.beginPath();
  oCtx.arc(c, c, size * 0.14, 0, Math.PI * 2);
  oCtx.fill();

  return off;
}

function pickParticleProfile(): ParticleProfile {
  const roll = Math.random();
  if (roll < 0.34) {
    return { key: 'skyDeep', trailColor: '47, 143, 232', radius: 2.3 + Math.random() * 2.2 };
  }
  if (roll < 0.5) {
    return { key: 'skyInk', trailColor: '27, 79, 138', radius: 1.9 + Math.random() * 1.8 };
  }
  if (roll < 0.88) {
    return { key: 'cloudHalo', trailColor: '91, 184, 255', radius: 2.8 + Math.random() * 2.6 };
  }
  return { key: 'amberAccent', trailColor: '232, 73, 43', radius: 2.1 + Math.random() * 1.9 };
}

export const AtmosphericBackground: React.FC = () => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const grainRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    const grainEl = grainRef.current;
    if (!stage || !canvas || !grainEl) return;

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const parallaxLayers = Array.from(
      stage.querySelectorAll<HTMLElement>('.deco-layer[data-depth]')
    );

    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let prefersReducedMotion = reducedMotionQuery.matches;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const pointer = {
      targetX: 0,
      targetY: 0,
      currentX: 0,
      currentY: 0,
    };

    const particles: Particle[] = [];
    let animationFrameId: number | null = null;
    let entryTimerId: number | null = null;
    let resizeTimerId: number | null = null;
    let lastTimestamp = 0;
    let elapsedTime = 0;
    let isPageVisible = document.visibilityState !== 'hidden';

    // Grain organique généré en mémoire (aucune image externe)
    const gCanvas = document.createElement('canvas');
    gCanvas.width = DECO_CONFIG.grain.size;
    gCanvas.height = DECO_CONFIG.grain.size;
    const gCtx = gCanvas.getContext('2d');
    if (gCtx) {
      const imgData = gCtx.createImageData(DECO_CONFIG.grain.size, DECO_CONFIG.grain.size);
      const buf = imgData.data;
      for (let i = 0; i < buf.length; i += 4) {
        const tone = 215 + Math.floor(Math.random() * 40);
        buf[i] = tone - 8;
        buf[i + 1] = tone - 2;
        buf[i + 2] = tone;
        buf[i + 3] = Math.floor(Math.random() * DECO_CONFIG.grain.alpha);
      }
      gCtx.putImageData(imgData, 0, 0);
      grainEl.style.backgroundImage = `url(${gCanvas.toDataURL('image/png')})`;
    }

    // Sprites pré-rendus (60 FPS, rendu normal sur fond clair)
    const sprites = {
      skyDeep: createGlowSprite({
        coreColor: DECO_CONFIG.colors.skyDeep,
        haloInner: 'rgba(47, 143, 232, 0.38)',
        haloOuter: 'rgba(91, 184, 255, 0.14)',
      }),
      skyInk: createGlowSprite({
        coreColor: DECO_CONFIG.colors.skyInk,
        haloInner: 'rgba(27, 79, 138, 0.28)',
        haloOuter: 'rgba(91, 184, 255, 0.10)',
      }),
      cloudHalo: createGlowSprite({
        coreColor: DECO_CONFIG.colors.cloud,
        haloInner: 'rgba(47, 143, 232, 0.56)',
        haloOuter: 'rgba(91, 184, 255, 0.24)',
      }),
      amberAccent: createGlowSprite({
        coreColor: DECO_CONFIG.colors.amberRed,
        haloInner: 'rgba(255, 154, 60, 0.45)',
        haloOuter: 'rgba(232, 73, 43, 0.14)',
      }),
    };

    const getTargetParticleCount = () => {
      if (width < 640) return DECO_CONFIG.particles.mobileCount;
      if (width < 1024) return DECO_CONFIG.particles.tabletCount;
      return DECO_CONFIG.particles.desktopCount;
    };

    const createParticle = (randomY = true): Particle => {
      const profile = pickParticleProfile();
      const speed =
        DECO_CONFIG.particles.minSpeed +
        Math.random() * (DECO_CONFIG.particles.maxSpeed - DECO_CONFIG.particles.minSpeed);
      const angle = -Math.PI * 0.5 + (Math.random() - 0.5) * 1.25;

      return {
        x: Math.random() * width,
        y: randomY ? Math.random() * height : height + 20,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        driftAmp: 6 + Math.random() * 14,
        driftFreq: 0.4 + Math.random() * 0.7,
        phase: Math.random() * Math.PI * 2,
        twinklePhase: Math.random() * Math.PI * 2,
        baseAlpha: 0.42 + Math.random() * 0.44,
        depth: 0.45 + Math.random() * 0.85,
        profile,
        trail: [],
      };
    };

    const syncParticles = () => {
      const targetCount = getTargetParticleCount();
      while (particles.length < targetCount) {
        particles.push(createParticle(true));
      }
      if (particles.length > targetCount) {
        particles.length = targetCount;
      }
    };

    const updateParallax = (dt: number) => {
      const ease = 1 - Math.pow(1 - DECO_CONFIG.parallax.lerpFactor, dt * 60);
      pointer.currentX += (pointer.targetX - pointer.currentX) * ease;
      pointer.currentY += (pointer.targetY - pointer.currentY) * ease;

      for (let i = 0; i < parallaxLayers.length; i++) {
        const layer = parallaxLayers[i];
        const depth = parseFloat(layer.dataset.depth || '1');
        const tx = -pointer.currentX * DECO_CONFIG.parallax.maxOffsetPx * depth;
        const ty = -pointer.currentY * DECO_CONFIG.parallax.maxOffsetPx * depth;
        layer.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
      }
    };

    const drawParticles = (dt: number) => {
      ctx.clearRect(0, 0, width, height);
      ctx.globalCompositeOperation = 'source-over';

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];

        if (dt > 0) {
          p.trail.push({ x: p.x, y: p.y });
          if (p.trail.length > DECO_CONFIG.particles.trailLength) {
            p.trail.shift();
          }

          const swayX = Math.cos(elapsedTime * p.driftFreq + p.phase) * p.driftAmp;
          p.x += (p.vx + swayX) * dt;
          p.y += p.vy * dt;

          const margin = 36;
          if (p.y < -margin) {
            p.y = height + margin;
            p.x = Math.random() * width;
            p.trail.length = 0;
          } else if (p.x < -margin) {
            p.x = width + margin;
            p.trail.length = 0;
          } else if (p.x > width + margin) {
            p.x = -margin;
            p.trail.length = 0;
          }
        }

        const pxOffset = pointer.currentX * DECO_CONFIG.parallax.particleInfluence * p.depth;
        const pyOffset = pointer.currentY * DECO_CONFIG.parallax.particleInfluence * p.depth;
        const drawX = p.x + pxOffset;
        const drawY = p.y + pyOffset;

        const twinkle =
          0.72 +
          0.28 * Math.sin(elapsedTime * DECO_CONFIG.particles.twinkleSpeed + p.twinklePhase);
        const alpha = Math.max(0.15, Math.min(1, p.baseAlpha * twinkle));

        if (p.trail.length > 1) {
          for (let t = 1; t < p.trail.length; t++) {
            const prev = p.trail[t - 1];
            const curr = p.trail[t];
            const ratio = t / p.trail.length;
            ctx.strokeStyle = `rgba(${p.profile.trailColor}, ${(alpha * 0.22 * ratio).toFixed(3)})`;
            ctx.lineWidth = Math.max(0.7, p.profile.radius * 0.65 * ratio);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(prev.x + pxOffset, prev.y + pyOffset);
            ctx.lineTo(curr.x + pxOffset, curr.y + pyOffset);
            ctx.stroke();
          }
        }

        const sprite = sprites[p.profile.key];
        const diameter = p.profile.radius * DECO_CONFIG.particles.blurGlowScale * 2;
        ctx.globalAlpha = alpha;
        ctx.drawImage(sprite, drawX - diameter / 2, drawY - diameter / 2, diameter, diameter);
      }

      ctx.globalAlpha = 1;
    };

    const renderStaticFrame = () => {
      updateParallax(1 / 60);
      drawParticles(0);
    };

    const resizeCanvas = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      syncParticles();
      if (prefersReducedMotion) {
        renderStaticFrame();
      }
    };

    const loop = (timestamp: number) => {
      if (!isPageVisible || prefersReducedMotion) {
        animationFrameId = null;
        return;
      }

      if (!lastTimestamp) lastTimestamp = timestamp;
      const dt = Math.min((timestamp - lastTimestamp) / 1000, 0.05);
      lastTimestamp = timestamp;
      elapsedTime += dt;

      updateParallax(dt);
      drawParticles(dt);

      animationFrameId = window.requestAnimationFrame(loop);
    };

    const startLoop = () => {
      if (prefersReducedMotion || !isPageVisible || animationFrameId !== null) return;
      lastTimestamp = 0;
      animationFrameId = window.requestAnimationFrame(loop);
    };

    const stopLoop = () => {
      if (animationFrameId !== null) {
        window.cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (prefersReducedMotion) return;
      pointer.targetX = (event.clientX / Math.max(1, width) - 0.5) * 2;
      pointer.targetY = (event.clientY / Math.max(1, height) - 0.5) * 2;
    };

    const handlePointerLeave = () => {
      pointer.targetX = 0;
      pointer.targetY = 0;
    };

    const handleResize = () => {
      if (resizeTimerId !== null) window.clearTimeout(resizeTimerId);
      resizeTimerId = window.setTimeout(resizeCanvas, 90);
    };

    const handleVisibilityChange = () => {
      isPageVisible = document.visibilityState !== 'hidden';
      if (isPageVisible) {
        stage.classList.remove('is-paused');
        startLoop();
      } else {
        stage.classList.add('is-paused');
        stopLoop();
      }
    };

    const handleMotionChange = (e: MediaQueryListEvent) => {
      prefersReducedMotion = e.matches;
      if (prefersReducedMotion) {
        stopLoop();
        renderStaticFrame();
      } else {
        startLoop();
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerleave', handlePointerLeave);
    window.addEventListener('resize', handleResize, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (typeof reducedMotionQuery.addEventListener === 'function') {
      reducedMotionQuery.addEventListener('change', handleMotionChange);
    }

    resizeCanvas();

    if (prefersReducedMotion) {
      stage.classList.add('is-ready');
      renderStaticFrame();
    } else {
      entryTimerId = window.requestAnimationFrame(() => {
        entryTimerId = window.requestAnimationFrame(() => {
          stage.classList.add('is-ready');
          startLoop();
        });
      });
    }

    return () => {
      stopLoop();
      if (entryTimerId !== null) window.cancelAnimationFrame(entryTimerId);
      if (resizeTimerId !== null) window.clearTimeout(resizeTimerId);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerleave', handlePointerLeave);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (typeof reducedMotionQuery.removeEventListener === 'function') {
        reducedMotionQuery.removeEventListener('change', handleMotionChange);
      }
    };
  }, []);

  return (
    <div ref={stageRef} className="deco-stage" aria-hidden="true">
      {/* Couche 1 : Mesh gradient de fond */}
      <div className="deco-layer" data-entry="1" data-depth="0.25">
        <div className="deco-mesh-field" />
        <div className="deco-mesh-field deco-mesh-field--secondary" />
      </div>

      {/* Couche 2 : Blobs organiques flous (bleu ciel, blanc nuage, 1 accent rouge ambré) */}
      <div className="deco-layer" data-entry="2" data-depth="0.55">
        <div className="deco-blob deco-blob--sky-1" />
        <div className="deco-blob deco-blob--sky-2" />
        <div className="deco-blob deco-blob--sky-3" />
        <div className="deco-blob deco-blob--cloud-1" />
        <div className="deco-blob deco-blob--cloud-2" />
        <div className="deco-blob deco-blob--amber-accent" />
      </div>

      {/* Couche 3 : Aurore boréale diurne & rayons lumineux */}
      <div className="deco-layer" data-entry="3" data-depth="0.85">
        <div className="deco-aurora-ribbon deco-aurora-ribbon--1" />
        <div className="deco-aurora-ribbon deco-aurora-ribbon--2" />
        <div className="deco-light-beam deco-light-beam--left" />
        <div className="deco-light-beam deco-light-beam--right" />
      </div>

      {/* Couche 4 : Grille, lignes fines bleu encre et formes en verre (glassmorphism) */}
      <div className="deco-layer" data-entry="4" data-depth="1.25">
        <div className="deco-grid-subtle" />

        <svg className="geo-svg-lines" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
          <defs>
            <linearGradient id="lineSkyGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#1B4F8A" stopOpacity="0" />
              <stop offset="35%" stopColor="#2F8FE8" stopOpacity="0.24" />
              <stop offset="70%" stopColor="#1B4F8A" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#2F8FE8" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="lineAmberGrad" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#E8492B" stopOpacity="0" />
              <stop offset="50%" stopColor="#E8492B" stopOpacity="0.28" />
              <stop offset="80%" stopColor="#FF9A3C" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#FF9A3C" stopOpacity="0" />
            </linearGradient>
          </defs>

          <line x1="-60" y1="680" x2="1520" y2="190" stroke="url(#lineSkyGrad)" strokeWidth="1" />
          <line x1="120" y1="-40" x2="1180" y2="940" stroke="url(#lineSkyGrad)" strokeWidth="0.85" />
          <line x1="880" y1="-40" x2="1480" y2="490" stroke="url(#lineAmberGrad)" strokeWidth="1" />

          <g className="geo-orbit-slow">
            <circle
              cx="720"
              cy="450"
              r="340"
              fill="none"
              stroke="#1B4F8A"
              strokeOpacity="0.11"
              strokeWidth="0.9"
              strokeDasharray="6 10"
            />
            <circle
              cx="720"
              cy="450"
              r="460"
              fill="none"
              stroke="#2F8FE8"
              strokeOpacity="0.14"
              strokeWidth="0.8"
            />
          </g>

          <g className="geo-orbit-reverse">
            <circle
              cx="1140"
              cy="240"
              r="195"
              fill="none"
              stroke="#2F8FE8"
              strokeOpacity="0.16"
              strokeWidth="0.9"
              strokeDasharray="3 12"
            />
            <circle
              cx="290"
              cy="640"
              r="165"
              fill="none"
              stroke="#1B4F8A"
              strokeOpacity="0.12"
              strokeWidth="0.9"
            />
          </g>
        </svg>

        <div className="glass-shape glass-ring--hero" />
        <div className="glass-shape glass-disc--bottom" />
        <div className="glass-shape glass-ring--amber-accent" />
        <div className="glass-shape glass-orb--mid" />
      </div>

      {/* Couche 5 : Particules lumineuses (Canvas 2D) */}
      <div className="deco-layer" data-entry="5" data-depth="1.6">
        <canvas ref={canvasRef} id="deco-particles" />
      </div>

      {/* Couche 6 : Grain subtil et vignettage bleu ciel */}
      <div ref={grainRef} className="deco-grain" />
      <div className="deco-vignette" />
    </div>
  );
};
