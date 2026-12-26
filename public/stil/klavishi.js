/* ERG 1.4.0, ход клавиши. Подключить в конце страницы рядом с klavishi.css, путь к кадрам берётся от этого файла. */
;(() => {
  const ya = document.currentScript, K = (ya && ya.dataset.k) || '.k,.k-vse button,.k-vse a.erg-btn'
  // Нажатие рисует :active в стилях, а вверх клавиша идёт через приподнятый кадр, как кнопка ручки на пружине.
  document.addEventListener('pointerup', e => {
    const k = e.target.closest && e.target.closest(K); if (!k || k.disabled || k.classList.contains('goly')) return
    k.classList.remove('otskok'); void k.offsetWidth; k.classList.add('otskok')
  }, true)
  document.addEventListener('animationend', e => { if (e.animationName === 'kl-hod') e.target.classList.remove('otskok') }, true)
  // Без слушателя касания Safari на iPhone не показывает :active вовсе.
  document.addEventListener('touchstart', () => {}, { passive: true })
  // Кадры хода грузим сразу и держим. Иначе первое наведение и первое нажатие стирают клавишу, пока кадр едет с сервера.
  const baza = ya && ya.src ? new URL('kl/', ya.src).href : '', zapas = {}
  const gret = () => { const n = document.documentElement.dataset.theme === 'dark' ? 'n' : ''
    for (const v of ['kl-white', 'kl-ink' + n, 'ru-ink' + n, 'ru-white', 'kl-red', 'kl-green']) for (const i of [1, 3, 0, 2]) {
      const a = v + '-' + i; if (!zapas[a]) (zapas[a] = new Image()).src = baza + a + '.webp' } }
  if (baza) { gret(); new MutationObserver(gret).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }) }
})()
