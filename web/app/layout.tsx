import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import Script from "next/script";
import "./globals.css";

const googleSans = localFont({
  src: "./fonts/google-sans-display.woff2",
  variable: "--font-google-sans",
});

const ANALYTICS_ID = "G-NMHJZ3H7H1";

export const metadata: Metadata = {
  title: "Earbleed",
  description: "Plays your YouTube Music library on macOS, Windows and Linux.",
};

export const viewport: Viewport = { themeColor: "#000000", viewportFit: "cover" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={googleSans.variable}>
      <body>
        {children}
        {/* Local runs and previews would skew the numbers. */}
        {process.env.VERCEL_ENV === "production" && (
          <>
            <Script src={`https://www.googletagmanager.com/gtag/js?id=${ANALYTICS_ID}`} />
            <Script id="analytics">
              {`window.dataLayer = window.dataLayer || [];
              function gtag(){dataLayer.push(arguments);}
              gtag("js", new Date());
              gtag("config", "${ANALYTICS_ID}");`}
            </Script>
          </>
        )}
      </body>
    </html>
  );
}
