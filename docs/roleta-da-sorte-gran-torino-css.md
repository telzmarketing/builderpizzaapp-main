# CSS de referência — Roleta da Sorte Gran Torino

Documento de referência visual para uma futura implementação da Roleta da Sorte no ERP.

Este arquivo não altera o ERP e não deve ser importado automaticamente. O CSS abaixo reproduz a direção visual da imagem fornecida: fundo azul-marinho, detalhes dourados/laranja, tipografia clara, roleta circular com seis fatias, botão principal laranja e barra inferior arredondada.

## CSS

```css
:root {
  --gt-navy-950: #06101e;
  --gt-navy-900: #091526;
  --gt-navy-850: #0d1b2d;
  --gt-navy-800: #13243a;
  --gt-navy-700: #20364e;
  --gt-white: #f8fafc;
  --gt-muted: #d8e0e9;
  --gt-orange-500: #ff9700;
  --gt-orange-600: #ee7f00;
  --gt-gold-300: #ffd45a;
  --gt-gold-500: #f5a400;
  --gt-gold-700: #b86700;
  --gt-shadow: 0 18px 42px rgba(0, 0, 0, 0.42);
  --gt-soft-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
  --gt-radius-pill: 999px;
  --gt-wheel-size: min(78vw, 620px);
  --gt-segment-count: 6;
  --gt-segment-angle: calc(360deg / var(--gt-segment-count));
}

.gt-roulette-page {
  min-height: 100dvh;
  overflow-x: hidden;
  color: var(--gt-white);
  background:
    radial-gradient(circle at 50% 38%, rgba(28, 51, 78, 0.38), transparent 36rem),
    linear-gradient(180deg, var(--gt-navy-900) 0%, var(--gt-navy-950) 100%);
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont,
    "Segoe UI", sans-serif;
}

.gt-roulette-page * {
  box-sizing: border-box;
}

.gt-roulette-header {
  min-height: 128px;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 24px;
  padding: 16px clamp(24px, 6vw, 72px);
  border-bottom: 1px solid rgba(180, 201, 224, 0.2);
}

.gt-roulette-header__menu,
.gt-roulette-header__search {
  width: 48px;
  height: 48px;
  display: grid;
  place-items: center;
  color: var(--gt-white);
  background: transparent;
  border: 0;
  cursor: pointer;
}

.gt-roulette-header__menu { justify-self: start; }
.gt-roulette-header__search { justify-self: end; }

.gt-roulette-header__menu-lines {
  width: 44px;
  display: grid;
  gap: 8px;
}

.gt-roulette-header__menu-lines span {
  height: 5px;
  border-radius: var(--gt-radius-pill);
  background: var(--gt-white);
}

.gt-roulette-header__logo {
  width: clamp(170px, 27vw, 285px);
  max-height: 92px;
  object-fit: contain;
}

.gt-roulette-header__search-icon {
  width: 30px;
  height: 30px;
  border: 4px solid var(--gt-white);
  border-radius: 50%;
  position: relative;
}

.gt-roulette-header__search-icon::after {
  content: "";
  position: absolute;
  width: 16px;
  height: 4px;
  right: -12px;
  bottom: -7px;
  border-radius: 4px;
  background: var(--gt-white);
  transform: rotate(48deg);
}

.gt-roulette-main {
  width: min(100%, 980px);
  margin: 0 auto;
  padding: clamp(34px, 5vw, 68px) 20px 48px;
  text-align: center;
}

.gt-roulette-title {
  margin: 0;
  color: var(--gt-white);
  font-size: clamp(2.5rem, 7vw, 5.2rem);
  font-weight: 850;
  line-height: 0.98;
  letter-spacing: -0.055em;
  text-shadow: 0 4px 0 rgba(0, 0, 0, 0.18);
}

.gt-roulette-title strong {
  color: var(--gt-orange-500);
}

.gt-roulette-subtitle {
  display: flex;
  align-items: center;
  gap: clamp(16px, 4vw, 36px);
  margin: 24px auto 34px;
  color: var(--gt-white);
  font-size: clamp(1.1rem, 2.8vw, 2rem);
  font-weight: 700;
}

.gt-roulette-subtitle::before,
.gt-roulette-subtitle::after {
  content: "";
  flex: 1;
  height: 3px;
  border-radius: var(--gt-radius-pill);
  background: linear-gradient(90deg, transparent, var(--gt-gold-500));
}

.gt-roulette-subtitle::after {
  background: linear-gradient(90deg, var(--gt-gold-500), transparent);
}

.gt-roulette-stage {
  position: relative;
  width: var(--gt-wheel-size);
  aspect-ratio: 1;
  margin: 0 auto 32px;
  display: grid;
  place-items: center;
}

.gt-roulette-wheel {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border: clamp(8px, 1.2vw, 14px) solid var(--gt-gold-500);
  border-radius: 50%;
  background:
    conic-gradient(
      from -30deg,
      var(--gt-orange-600) 0deg 60deg,
      var(--gt-navy-850) 60deg 120deg,
      var(--gt-orange-600) 120deg 180deg,
      var(--gt-navy-850) 180deg 240deg,
      var(--gt-orange-600) 240deg 300deg,
      var(--gt-navy-850) 300deg 360deg
    );
  box-shadow:
    inset 0 0 0 4px rgba(255, 235, 153, 0.52),
    inset 0 0 26px rgba(0, 0, 0, 0.42),
    var(--gt-shadow);
  transform: rotate(0deg);
  transform-origin: center;
}

.gt-roulette-wheel.is-spinning {
  animation: gt-roulette-spin 4.8s cubic-bezier(0.12, 0.78, 0.12, 1) both;
}

@keyframes gt-roulette-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(2160deg); }
}

.gt-roulette-segment {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: start center;
  padding-top: 9%;
  transform: rotate(calc(var(--segment-index) * var(--gt-segment-angle)));
  transform-origin: center;
  pointer-events: none;
}

.gt-roulette-segment__content {
  width: 28%;
  display: grid;
  justify-items: center;
  gap: 6px;
  color: var(--gt-white);
  text-align: center;
  transform: rotate(calc(var(--segment-index) * -1 * var(--gt-segment-angle)));
}

.gt-roulette-segment__icon {
  width: clamp(32px, 6vw, 58px);
  height: clamp(32px, 6vw, 58px);
  object-fit: contain;
  filter: brightness(0) invert(1) drop-shadow(0 2px 1px rgba(0, 0, 0, 0.22));
}

.gt-roulette-segment__label {
  max-width: 150px;
  font-size: clamp(0.85rem, 2vw, 1.5rem);
  font-weight: 800;
  line-height: 1.05;
  text-shadow: 0 2px 2px rgba(0, 0, 0, 0.42);
}

.gt-roulette-segment__label em {
  display: block;
  color: var(--gt-white);
  font-size: 1.55em;
  font-style: normal;
  font-weight: 900;
}

.gt-roulette-center {
  position: absolute;
  z-index: 3;
  width: 24%;
  aspect-ratio: 1;
  display: grid;
  place-items: center;
  padding: 8%;
  border: clamp(5px, 0.8vw, 9px) solid var(--gt-gold-500);
  border-radius: 50%;
  background: var(--gt-navy-950);
  box-shadow: inset 0 0 14px rgba(0, 0, 0, 0.52), var(--gt-soft-shadow);
}

.gt-roulette-center img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.gt-roulette-pointer {
  position: absolute;
  z-index: 5;
  top: -2.5%;
  left: 50%;
  width: 0;
  height: 0;
  border-right: clamp(25px, 4vw, 40px) solid transparent;
  border-bottom: clamp(48px, 7vw, 76px) solid var(--gt-white);
  border-left: clamp(25px, 4vw, 40px) solid transparent;
  filter: drop-shadow(0 3px 2px rgba(0, 0, 0, 0.42));
  transform: translateX(-50%);
}

.gt-roulette-pointer::after {
  content: "";
  position: absolute;
  top: -2px;
  left: 50%;
  width: 0;
  height: 0;
  border-right: clamp(22px, 3.5vw, 36px) solid transparent;
  border-bottom: clamp(42px, 6.2vw, 68px) solid var(--gt-white);
  border-left: clamp(22px, 3.5vw, 36px) solid transparent;
  transform: translateX(-50%);
}

.gt-roulette-action {
  min-width: min(92vw, 640px);
  min-height: 78px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 20px;
  padding: 16px 34px;
  color: var(--gt-white);
  background: linear-gradient(180deg, #ffa818 0%, var(--gt-orange-600) 100%);
  border: 2px solid rgba(255, 222, 112, 0.92);
  border-radius: var(--gt-radius-pill);
  box-shadow: 0 8px 0 rgba(174, 80, 0, 0.35), 0 16px 28px rgba(0, 0, 0, 0.28);
  font-size: clamp(1.35rem, 3.4vw, 2.35rem);
  font-weight: 900;
  letter-spacing: 0.015em;
  cursor: pointer;
  transition: transform 160ms ease, filter 160ms ease;
}

.gt-roulette-action:hover { filter: brightness(1.08); transform: translateY(-2px); }
.gt-roulette-action:active { transform: translateY(3px); box-shadow: 0 4px 0 rgba(174, 80, 0, 0.35); }
.gt-roulette-action:disabled { cursor: not-allowed; opacity: 0.6; filter: grayscale(0.25); }

.gt-roulette-action__play {
  width: 0;
  height: 0;
  border-top: 14px solid transparent;
  border-bottom: 14px solid transparent;
  border-left: 22px solid var(--gt-white);
}

.gt-roulette-status {
  width: min(92vw, 900px);
  min-height: 82px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 28px;
  margin: 32px auto 0;
  padding: 16px 28px;
  color: var(--gt-white);
  background: linear-gradient(100deg, rgba(21, 40, 62, 0.9), rgba(8, 20, 34, 0.92));
  border: 2px solid rgba(103, 132, 164, 0.4);
  border-radius: var(--gt-radius-pill);
  box-shadow: var(--gt-soft-shadow);
  font-size: clamp(1rem, 2.1vw, 1.45rem);
}

.gt-roulette-status strong { color: var(--gt-orange-500); }

.gt-roulette-status__divider {
  width: 2px;
  align-self: stretch;
  background: rgba(211, 224, 239, 0.45);
}

.gt-roulette-bottom-nav {
  width: min(96vw, 1060px);
  min-height: 116px;
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 8px;
  margin: 24px auto 0;
  padding: 14px 20px;
  background: linear-gradient(100deg, rgba(20, 37, 57, 0.96), rgba(10, 24, 39, 0.96));
  border: 2px solid rgba(103, 132, 164, 0.48);
  border-radius: 64px;
  box-shadow: var(--gt-soft-shadow);
}

.gt-roulette-bottom-nav__item {
  display: grid;
  place-items: center;
  gap: 8px;
  color: var(--gt-white);
  font-size: clamp(0.7rem, 1.6vw, 1.2rem);
  font-weight: 700;
  text-transform: uppercase;
}

.gt-roulette-bottom-nav__item svg,
.gt-roulette-bottom-nav__item img {
  width: clamp(28px, 4vw, 44px);
  height: clamp(28px, 4vw, 44px);
}

.gt-roulette-bottom-nav__item.is-active { color: var(--gt-orange-500); }

@media (max-width: 640px) {
  :root { --gt-wheel-size: min(92vw, 520px); }

  .gt-roulette-header {
    min-height: 84px;
    padding: 10px 16px;
  }

  .gt-roulette-header__menu,
  .gt-roulette-header__search {
    width: 38px;
    height: 38px;
  }

  .gt-roulette-header__menu-lines { width: 32px; gap: 6px; }
  .gt-roulette-header__menu-lines span { height: 4px; }
  .gt-roulette-header__logo { width: 160px; }

  .gt-roulette-main { padding-top: 28px; }
  .gt-roulette-title { font-size: clamp(2.55rem, 13vw, 4rem); }
  .gt-roulette-subtitle { margin-bottom: 26px; font-size: 1.05rem; }
  .gt-roulette-subtitle::before,
  .gt-roulette-subtitle::after { max-width: 55px; }

  .gt-roulette-action {
    min-width: 92vw;
    min-height: 64px;
    gap: 13px;
    padding: 12px 18px;
    font-size: 1.35rem;
  }

  .gt-roulette-status {
    gap: 12px;
    padding: 12px 14px;
    font-size: 0.86rem;
  }

  .gt-roulette-bottom-nav {
    min-height: 88px;
    padding: 10px 8px;
    border-radius: 42px;
  }

  .gt-roulette-bottom-nav__item { gap: 3px; font-size: 0.58rem; }
}

@media (prefers-reduced-motion: reduce) {
  .gt-roulette-wheel.is-spinning { animation: none; }
  .gt-roulette-action { transition: none; }
}
```

## Contrato visual mínimo esperado

O CSS pressupõe estes papéis de elementos:

```html
<main class="gt-roulette-page">
  <section class="gt-roulette-stage">
    <div class="gt-roulette-pointer" aria-hidden="true"></div>

    <div class="gt-roulette-wheel" data-segment-count="6">
      <div class="gt-roulette-segment" style="--segment-index: 0">
        <div class="gt-roulette-segment__content">
          <img class="gt-roulette-segment__icon" src="icone.svg" alt="">
          <span class="gt-roulette-segment__label"><em>30%</em>na Pizza<br>de Muçarela</span>
        </div>
      </div>
      <!-- repetir para os demais segmentos, usando --segment-index de 1 a 5 -->
    </div>

    <div class="gt-roulette-center">
      <img src="logo-gran-torino.svg" alt="Gran Torino Pizzaria">
    </div>
  </section>

  <button class="gt-roulette-action" type="button">
    <span class="gt-roulette-action__play" aria-hidden="true"></span>
    Girar roleta
  </button>
</main>
```

O resultado do sorteio deve continuar vindo do backend. A classe `.is-spinning` deve apenas controlar a animação visual após o resultado já ter sido definido pelo servidor.
