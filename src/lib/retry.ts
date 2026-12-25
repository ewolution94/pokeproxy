// A picture that fails once is asked for once more a second later: TCGdex's image server and other
// hosts sometimes fail a first request they answer the next time, and a broken slot prints empty.
export function retry(img: HTMLImageElement) {
  let tried = '';
  const again = () => {
    const src = img.getAttribute('src') ?? '';
    if (!src || src.startsWith('blob:') || tried === src) {
      img.dataset.failed = '';
      return;
    }
    tried = src;
    setTimeout(() => {
      if (img.getAttribute('src') !== src) return;
      img.src = `${src}${src.includes('?') ? '&' : '?'}again=1`;
      tried = img.getAttribute('src') ?? '';
    }, 1000);
  };
  const loaded = () => delete img.dataset.failed;
  img.addEventListener('error', again);
  img.addEventListener('load', loaded);
  return { destroy() {
      img.removeEventListener('error', again);
      img.removeEventListener('load', loaded);
    },
  };
}
