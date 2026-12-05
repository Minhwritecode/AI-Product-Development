import { type ReactNode } from 'react';
import { LuminexLogo } from '../../components/LuminexLogo';
import './guest.css';

export type GuestLanguage = 'vi' | 'en';

export function GuestHeader({ language, onLanguage }: { language: GuestLanguage; onLanguage: (value: GuestLanguage) => void }) {
  return <header className="guest-header">
    <LuminexLogo size={34} />
    <div className="language-toggle" role="group" aria-label={language === 'vi' ? 'Ngôn ngữ' : 'Language'}>
      <button type="button" aria-label="Tiếng Việt" lang="vi" aria-pressed={language === 'vi'} onClick={() => onLanguage('vi')}>VI</button>
      <button type="button" aria-label="English" lang="en" aria-pressed={language === 'en'} onClick={() => onLanguage('en')}>EN</button>
    </div>
  </header>;
}

export function GuestFooter({ children }: { children: ReactNode }) {
  return <footer className="guest-footer">{children}</footer>;
}
