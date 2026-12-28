import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

const googleSans = localFont({
  src: "./fonts/google-sans-display.woff2",
  variable: "--font-google-sans",
});

export const metadata: Metadata = {
  title: "Earbleed",
  description: "Plays your YouTube Music library on macOS, Windows and Linux.",
};

export const viewport: Viewport = { themeColor: "#000000", viewportFit: "cover" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={googleSans.variable}>
      <body>{children}</body>
    </html>
  );
}
