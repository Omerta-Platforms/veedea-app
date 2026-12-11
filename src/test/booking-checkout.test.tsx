import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/lib/enquiries.functions', () => ({ submitLocationEnquiry: vi.fn() }));
vi.mock('@/lib/checkout.functions', () => ({
  startCheckout: vi.fn(async () => ({ reference: 'VEE-TEST', accessCode: 'ac', token: 't', expiresAt: new Date(Date.now() + 600_000).toISOString() })),
}));
vi.mock('@/lib/content', () => ({
  fetchFilms: vi.fn(async () => []),
  fetchScreenings: vi.fn(async () => [{ id: 's1', state: 'Lagos', city: 'Ikeja', venueName: 'Sample Cinema', address: '1 Road', date: '2027-01-05', time: '18:00', priceNgn: 3000, available: 50 }]),
  formatScreeningDate: (d: string) => d,
  formatTime: (t: string) => t,
}));

import { BookingProvider, useBooking } from '@/components/booking-dialog';

const film = { id: 'f1', title: 'The Last Light', image: '', genre: '', duration: '', rating: '' } as never;
function Opener() {
  const { openBooking } = useBooking();
  return <button onClick={() => openBooking(film)}>Get Tickets</button>;
}

afterEach(() => { cleanup(); delete window.PaystackPop; });

describe('Paystack popup from the booking window', () => {
  it('is clickable (no modal lock), and cancelling brings the booking back with the details kept', async () => {
    let callbacks: { onCancel?: () => void } = {};
    const opened = vi.fn();
    window.PaystackPop = class { resumeTransaction(_code: string, c: typeof callbacks) { callbacks = c; opened(); } } as never;

    render(<BookingProvider><Opener /></BookingProvider>);
    fireEvent.click(screen.getByText('Get Tickets'));
    fireEvent.change(await screen.findByLabelText('State'), { target: { value: 'Lagos' } });
    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Ikeja' } });
    fireEvent.click(screen.getByText('Sample Cinema'));
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Ada Obi' } });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'ada@mail.test' } });
    fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '08030000000' } });
    fireEvent.click(screen.getByRole('button', { name: /^Pay/ }));

    await waitFor(() => expect(opened).toHaveBeenCalled());
    // While Paystack is on screen there must be no modal dialog and no page-wide click block.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.body.style.pointerEvents).not.toBe('none'));

    callbacks.onCancel!();
    expect(await screen.findByRole('button', { name: /Resume payment/ })).toBeTruthy();
    expect((screen.getByLabelText('Full name') as HTMLInputElement).value).toBe('Ada Obi');
    expect((screen.getByLabelText('Email address') as HTMLInputElement).value).toBe('ada@mail.test');
  });
});
