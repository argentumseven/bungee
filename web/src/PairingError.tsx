import { useLayoutEffect, useRef, type ReactNode } from "react";

export function PairingError({ message, children }: { message: string; children?: ReactNode }) {
  const alert = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = alert.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [message]);

  return <div className="error pairing-error" ref={alert} role="alert" tabIndex={-1}>
    {message}
    {children}
  </div>;
}
