import { useEffect, useRef, useState } from 'react';
import product from '../../product.json';
import metadata from '../../package.json';

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const panel = useRef<HTMLElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [info, setInfo] = useState<{ version: string; copyright: string; productKey?: string }>({ version: metadata.version, copyright: product.copyright });
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    let mounted = true;
    window.hancraft?.productInfo?.().then(value => { if (mounted) setInfo(value); })
      .catch(() => { if (mounted) setUnavailable(true); });
    return () => { mounted = false; previous?.focus(); };
  }, []);
  return <div className="modal-backdrop about-backdrop"><section ref={panel} className="about-dialog" role="dialog" aria-modal="true" aria-label={`${product.editor} 정보`} onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
    if (event.key === 'Tab') {
      const controls = Array.from(panel.current!.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button,input'));
      const index = controls.indexOf(document.activeElement as HTMLButtonElement);
      if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === controls.length - 1)) {
        event.preventDefault(); controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
      }
    }
  }}>
    <div className="about-title">{product.editor} 정보</div>
    <div className="about-body"><img src="./assets/jaecom-icon.png" alt="ㅈ"/><h1>{product.name}</h1>
      <dl><div><dt>버전</dt><dd>{info.version}</dd></div>
      </dl>
      <p className="about-copyright">Copyright © 2026 {info.copyright}</p>
      <p className="about-copyright">본 제품은 한컴의 HWP 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.</p>
    </div>
    <div className="about-actions"><button ref={close} type="button" onClick={onClose}>닫기</button></div>
  </section></div>;
}
