import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Stellar WhatsApp Desk',
  description:
    'WhatsApp-native Stellar assistant with a 4-tool Code Mode MCP gateway and Yellow Tray human approvals.',
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#F7F6F3] text-[#141413] antialiased">{children}</body>
    </html>
  );
}
