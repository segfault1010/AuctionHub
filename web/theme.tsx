import { useState } from 'react';
import { Moon, Sun } from 'lucide-react';

const preference = 'auctionhub-theme';
const initialTheme = localStorage.getItem(preference) ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.dataset.theme = initialTheme;

export function ThemeSwitch() {
  const [dark, setDark] = useState(document.documentElement.dataset.theme === 'dark');
  return <button className="icon-button" aria-label="Dark mode" aria-pressed={dark} onClick={() => {
    const theme = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(preference, theme);
    setDark(!dark);
  }}>{dark ? <Sun size={19} /> : <Moon size={19} />}</button>;
}
