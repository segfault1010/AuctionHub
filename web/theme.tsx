import { useState } from 'react';
import { Gavel, Moon, Sun } from 'lucide-react';

const preference = 'auctionhub-theme';
const initialTheme = localStorage.getItem(preference) ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.dataset.theme = initialTheme;

export function Brand({ href = './', leave }: { href?: string; leave?: () => void }) {
  const wordmark = <><span className="brand-mark"><Gavel size={19} aria-hidden="true" /></span><span>AuctionHub</span></>;
  return leave
    ? <button className="brand" onClick={leave} aria-label="AuctionHub home">{wordmark}</button>
    : <a className="brand" href={href} aria-label="AuctionHub home">{wordmark}</a>;
}

export function ThemeSwitch() {
  const [dark, setDark] = useState(document.documentElement.dataset.theme === 'dark');
  return <button className="icon-button" aria-label="Dark mode" aria-pressed={dark} onClick={() => {
    const theme = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(preference, theme);
    setDark(!dark);
  }}>{dark ? <Sun size={19} /> : <Moon size={19} />}</button>;
}
