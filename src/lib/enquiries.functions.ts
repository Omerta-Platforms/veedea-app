import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { NIGERIAN_STATES } from './locations';

const phone = z.string().trim().regex(/^[+()\d\s-]{7,24}$/, 'Enter a valid phone number.');

export const locationEnquirySchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your full name.').max(120),
  email: z.string().trim().email('Enter a valid email address.').max(254),
  phone: z.union([phone, z.literal('')]).optional(),
  state: z.enum(NIGERIAN_STATES, { message: 'Choose your state.' }),
  city: z.string().trim().min(2, 'Enter your city.').max(80),
  filmId: z.string().uuid().nullable().optional(),
  ticketsInterested: z.number().int().min(1).max(500),
  marketingConsent: z.boolean(),
  website: z.string().max(0).optional(), // honeypot: real people leave this empty
});

export const contactMessageSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254),
  subject: z.string().trim().min(2).max(100),
  message: z.string().trim().min(10).max(3000),
  website: z.string().max(0).optional(),
});

export const submitLocationEnquiry = createServerFn({ method: 'POST' })
  .inputValidator((input: unknown) => locationEnquirySchema.parse(input))
  .handler(async ({ data }) => {
    if (data.website) return { ok: true as const }; // bot: pretend success, store nothing
    const { enforceRateLimit } = await import('./rate-limit.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    await enforceRateLimit('location_enquiry', 6, 3600);

    let filmTitle = '';
    if (data.filmId) {
      const { data: film } = await supabaseAdmin.from('films').select('title').eq('id', data.filmId).eq('is_published', true).maybeSingle();
      if (!film) throw new Error('That film is not available.');
      filmTitle = film.title as string;
    }
    const { error } = await supabaseAdmin.from('location_enquiries').insert({
      full_name: data.fullName, email: data.email.toLowerCase(), phone: data.phone || null,
      state: data.state, city: data.city, film_id: data.filmId ?? null, film_title: filmTitle,
      tickets_interested: data.ticketsInterested, marketing_consent: data.marketingConsent,
    });
    if (error) {
      console.error('Location enquiry failed', error.message);
      throw new Error('Your request could not be saved. Please try again.');
    }
    return { ok: true as const };
  });

export const submitContactMessage = createServerFn({ method: 'POST' })
  .inputValidator((input: unknown) => contactMessageSchema.parse(input))
  .handler(async ({ data }) => {
    if (data.website) return { ok: true as const };
    const { enforceRateLimit } = await import('./rate-limit.server');
    const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
    await enforceRateLimit('contact_message', 5, 3600);
    const { error } = await supabaseAdmin.from('company_enquiries').insert({
      name: data.name, email: data.email.toLowerCase(), subject: data.subject, message: data.message,
    });
    if (error) {
      console.error('Contact message failed', error.message);
      throw new Error('Your message could not be sent. Please try again.');
    }
    return { ok: true as const };
  });
