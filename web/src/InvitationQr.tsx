import { useEffect, useState } from "react";
import QRCode from "qrcode";

export function InvitationQr({ text, alt }: { text: string; alt: string }) {
  const [alternate, setAlternate] = useState(false);
  const [image, setImage] = useState<{ text: string; src: string }>();
  useEffect(() => {
    let current = true;
    // Encode exactly the same bytes either way. Changing error correction
    // rearranges the squares without requesting a new invitation or token.
    QRCode.toDataURL([{ mode: "byte", data: new TextEncoder().encode(text) }], {
      scale: 3, margin: 4, errorCorrectionLevel: alternate ? "Q" : "M",
    }).then(src => { if (current) setImage({ text, src }); })
      .catch(() => { if (current) setImage({ text, src: "" }); });
    return () => { current = false; };
  }, [text, alternate]);

  if (image?.text !== text) return null;
  return <div className="invitation-qr">
    {image.src
      ? <img className="qr" src={image.src} alt={alt} />
      : <p role="alert">Couldn’t draw the QR code. Copy the invitation text below.</p>}
    <button type="button" className="text-button" onClick={() => setAlternate(value => !value)}>
      Redraw QR code
    </button>
  </div>;
}
