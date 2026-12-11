import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowRight, Menu, Search, X, Ticket } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useBooking } from './booking-dialog';
import { useSiteChrome, useSiteImage } from './site-content';

const NAV = [
  { title: 'Home', to: '/' },
  { title: 'Our Films', to: '/films' },
  { title: 'Cinemas', to: '/cinemas' },
  { title: 'About Veedea', to: '/about' },
  { title: 'The Journal', to: '/journal' },
  { title: 'Contact', to: '/contact' },
] as const;

export function Header({ internal = false, active = 'Home', onBook, onSearch }: { internal?: boolean; active?: string; onBook?: () => void; onSearch?: () => void }) {
  const [menu, setMenu] = useState(false);
  const { openBooking } = useBooking();
  const logo = useSiteImage('brand_logo');
  return (
    <header className={`site-nav ${internal ? 'internal' : ''}`}>
      <Link to="/" className="brand" aria-label="Veedea home"><img src={logo.url} alt={logo.alt || 'Veedea'} width={1920} height={450} /></Link>
      <nav aria-label="Main navigation" className={`nav-links ${menu ? 'open' : ''}`}>
        {NAV.map((l) => <Link key={l.title} to={l.to} data-active={active === l.title} onClick={() => setMenu(false)}>{l.title}</Link>)}
      </nav>
      <div className="nav-actions">
        {onSearch && <Button variant="ghost" size="icon" aria-label="Search films" title="Search films" onClick={onSearch}><Search size={17} /></Button>}
        <Button variant="cinema" onClick={onBook ?? (() => openBooking())}><Ticket /> Get tickets</Button>
        <Button className="mobile-menu" variant="ghost" size="icon" aria-label={menu ? 'Close menu' : 'Open menu'} onClick={() => setMenu(!menu)}>{menu ? <X /> : <Menu />}</Button>
      </div>
    </header>
  );
}

export function Footer() {
  const logo = useSiteImage('brand_logo');
  const { contact, social } = useSiteChrome();
  const socials = ([['Instagram', social.instagram], ['Facebook', social.facebook], ['X', social.x], ['YouTube', social.youtube], ['TikTok', social.tiktok]] as const).filter(([, url]) => /^https?:\/\//.test(url));
  return (
    <footer className="footer">
      <div className="footer-top">
        <Link to="/" className="brand"><img src={logo.url} alt={logo.alt || 'Veedea'} loading="lazy" width={1920} height={450} /></Link>
        <div className="footer-links">
          <Link to="/films">Our films</Link><Link to="/cinemas">Cinemas</Link><Link to="/about">Our story</Link><Link to="/journal">The journal</Link><Link to="/my-tickets">My tickets</Link><Link to="/contact">Work with us</Link>
          {contact.email && <a href={`mailto:${contact.email}`}>{contact.email}</a>}
          {contact.phone && <a href={`tel:${contact.phone.replace(/[^+\d]/g, '')}`}>{contact.phone}</a>}
          {socials.map(([name, url]) => <a key={name} href={url} target="_blank" rel="noopener noreferrer">{name}</a>)}
        </div>
      </div>
      <div className="footer-bottom">
        <span>© {new Date().getFullYear()} Veedea Productions. Every story matters.{contact.address ? ` ${contact.address}.` : ''}</span>
        <span>Original stories. A world of possibilities.</span>
      </div>
    </footer>
  );
}

export function UpdatesBand() {
  return (
    <section className="newsletter">
      <div><h2>Don’t miss the next story.</h2><p>Premieres, new releases, and a closer look behind the scenes.</p></div>
      <Button variant="cinemaOutline" asChild><Link to="/journal">Explore the journal <ArrowRight /></Link></Button>
    </section>
  );
}

export function PageShell({ children, active }: { children: React.ReactNode; active: string }) {
  return <><Header internal active={active} /><main>{children}</main><UpdatesBand /><Footer /></>;
}
