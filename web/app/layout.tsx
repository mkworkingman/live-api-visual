import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Live API Visual",
  description: "Live data on a 3D globe",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
