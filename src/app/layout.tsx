import type { Metadata, Viewport } from 'next';
import { Fraunces, Geist_Mono, Mukta, Tiro_Devanagari_Hindi } from 'next/font/google';
import './globals.css';

const body = Mukta({ variable: '--font-body', subsets: ['latin', 'devanagari'], weight: ['400', '500', '600', '700'] });
const fraunces = Fraunces({ variable: '--font-fraunces', subsets: ['latin'] });
const tiro = Tiro_Devanagari_Hindi({ variable: '--font-tiro', subsets: ['devanagari', 'latin'], weight: '400' });
const geistMono = Geist_Mono({ variable: '--font-geist-mono', subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Twiggy Genie — order food by just saying it',
  description: 'Twiggy food delivery with Genie, an AI ordering agent, and a remote MCP server for Claude, ChatGPT, Gemini and Cursor.',
};

export const viewport: Viewport = { themeColor: '#8a1c2b' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${body.variable} ${fraunces.variable} ${tiro.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
