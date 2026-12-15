import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Barlow handles body, buttons, labels and microcopy.
const barlow = localFont({
  variable: "--font-barlow",
  display: "swap",
  adjustFontFallback: "Arial",
  src: [
    {
      path: "../node_modules/@fontsource/barlow/files/barlow-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/barlow/files/barlow-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/barlow/files/barlow-latin-600-normal.woff2",
      weight: "600",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/barlow/files/barlow-latin-700-normal.woff2",
      weight: "700",
      style: "normal",
    },
  ],
});

// Barlow Condensed is the instrument face: the runway figure, money numerals
// and headings, via .font-display.
const barlowCondensed = localFont({
  variable: "--font-barlow-condensed",
  display: "swap",
  adjustFontFallback: "Arial",
  src: [
    {
      path: "../node_modules/@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff2",
      weight: "600",
      style: "normal",
    },
    {
      path: "../node_modules/@fontsource/barlow-condensed/files/barlow-condensed-latin-800-normal.woff2",
      weight: "800",
      style: "normal",
    },
  ],
});

// One-time cleanup of the old theme choice; light is the only theme now.
const themeCleanup = `try{localStorage.removeItem("tally-theme")}catch(e){}`;

export const metadata: Metadata = {
  title: "Tally — Personal Finance Tracker",
  description:
    "Track your spending, understand your runway, and take control of your finances.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${barlow.variable} ${barlowCondensed.variable} h-full`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeCleanup }} />
      </head>
      <body className="min-h-full flex flex-col bg-[var(--color-background)] text-[var(--color-foreground)]">
        {children}
      </body>
    </html>
  );
}
