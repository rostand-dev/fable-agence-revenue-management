import QRCode from "qrcode";

/** QR code en SVG (généré ici, côté serveur : le secret ne quitte jamais la page vers un service tiers). Module sombre sur fond blanc, marge de 2 modules. */
export async function qrSvg(text: string): Promise<string> {
  return QRCode.toString(text, { type: "svg", errorCorrectionLevel: "M", margin: 2, color: { dark: "#0b0e1a", light: "#ffffff" } });
}
