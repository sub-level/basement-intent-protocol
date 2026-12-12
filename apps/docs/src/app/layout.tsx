import type { Metadata, Viewport } from "next";
import { Figtree } from "next/font/google";
import { Chrome } from "@/components/Chrome";
import { COINGECKO_API_URL } from "@/lib/constants";
import "./globals.css";

const figtree = Figtree({
  subsets: ["latin"],
  variable: "--font-figtree",
});

export const metadata: Metadata = {
  title: {
    default: "Basement Intent Protocol docs",
    template: "%s · Basement Intent Protocol",
  },
  description:
    "Docs for the Basement Intent Protocol: market-gated Solana intents checked against signed CoinGecko data.",
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={figtree.variable}>
      <body>
        <Chrome>{children}</Chrome>
        <footer className="footer">
          <div className="footer-inner">
            <p className="footer-title">Basement Intent Protocol</p>
            <p className="footer-text">
              Market prices, historical charts, DEX pool liquidity, and Solana token security data are
              powered by <a href={COINGECKO_API_URL}>CoinGecko API</a>.
            </p>
            <p className="footer-text">The program is configured for localnet and devnet in Anchor.toml. There is no mainnet entry.</p>
          </div>
        </footer>
      </body>
    </html>
  );
}
