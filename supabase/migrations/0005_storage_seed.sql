-- VEEDEA 0005: storage bucket + starting content (all of it editable from the dashboard).

-- ------------------------------------------------------------------ storage
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('veedea-media', 'veedea-media', true, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/avif'])
on conflict (id) do update set public = true, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/avif'];

create or replace function public.can_upload_media() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_permission('media.manage') or public.has_permission('movies.manage')
      or public.has_permission('cinemas.manage') or public.has_permission('events.manage');
$$;
grant execute on function public.can_upload_media() to authenticated, service_role;

create policy "Anyone can view Veedea media" on storage.objects
  for select to anon, authenticated using (bucket_id = 'veedea-media');
create policy "Staff upload Veedea media" on storage.objects
  for insert to authenticated with check (bucket_id = 'veedea-media' and (select public.can_upload_media()));
create policy "Staff replace Veedea media" on storage.objects
  for update to authenticated using (bucket_id = 'veedea-media' and (select public.can_upload_media()))
  with check (bucket_id = 'veedea-media' and (select public.can_upload_media()));
create policy "Staff delete Veedea media" on storage.objects
  for delete to authenticated using (bucket_id = 'veedea-media' and (select public.can_upload_media()));

-- ---------------------------------------------------------------- website images
-- Defaults point at the images shipped with the site (/assets/...). Replace them in the dashboard.
insert into public.website_media (slot, label, description, page_group, image_url, alt_text, target_width, target_height) values
  ('brand_logo', 'Veedea logo', 'Header and footer logo. Wide transparent logo works best.', 'Brand', '/assets/veedea-logo.webp', 'Veedea', 1920, 454),
  ('home_cinema_band', 'Homepage: cinema experience image', 'Large image beside the "Cinema experience" text on the homepage.', 'Homepage', '/assets/cinema.jpg', 'Audience watching a film in a cinema', 1400, 933),
  ('home_production_story', 'Homepage: production highlights image', 'Image in the production / company introduction section.', 'Homepage', '/assets/production.jpg', 'Veedea film crew on set', 1200, 811),
  ('about_production', 'About page: production image', 'Main image on the About Veedea page.', 'About', '/assets/production.jpg', 'Veedea film crew on set', 1200, 811),
  ('about_craft', 'About page: craft image', 'Second image on the About Veedea page.', 'About', '/assets/film.jpg', 'Cinematic still from a Veedea production', 1200, 800),
  ('journal_1', 'Journal: article 1 image', 'Card and article image for the first journal story.', 'Journal', '/assets/production.jpg', 'Veedea production at work', 1200, 800),
  ('journal_2', 'Journal: article 2 image', 'Card and article image for the second journal story.', 'Journal', '/assets/cinema.jpg', 'A shared movie night', 1200, 800),
  ('journal_3', 'Journal: article 3 image', 'Card and article image for the third journal story.', 'Journal', '/assets/film.jpg', 'African stories on screen', 1200, 800)
on conflict (slot) do nothing;

-- ---------------------------------------------------------------- settings
-- Contact details start empty and stay hidden on the site until you fill them in (Dashboard > Settings).
insert into public.site_settings (key, value) values
  ('contact', '{"email":"","phone":"","address":"","hours":""}'),
  ('social', '{"instagram":"","facebook":"","x":"","youtube":"","tiktok":""}')
on conflict (key) do nothing;
insert into public.ticket_settings (id) values (1) on conflict (id) do nothing;

-- -------------------------------------------------------------------- films
-- The three films already on the site. Edit, replace or delete them in the dashboard.
insert into public.films (id, slug, title, tagline, short_description, description, genres, release_date, duration_minutes,
                          age_rating, poster_url, banner_url, is_published, is_featured, sort_order) values
  ('aa000000-0000-4000-8000-000000000001', 'the-last-light', 'The Last Light', 'Every city has a secret.',
   'In a city that never slows down, three lives collide over one secret. A gripping story of loyalty, ambition, and the choices that change everything.',
   'When a young journalist uncovers a story powerful enough to shake Lagos, an old friend and a stranger become her only allies. As the city closes in, they must decide how much they are willing to lose for the truth. Set against the electric pulse of Lagos, The Last Light explores what remains when trust is put to the ultimate test.',
   array['Thriller'], date '2026-01-01', 118, '16+', '/assets/last-light.jpg', '/assets/last-light.jpg', true, false, 1),
  ('aa000000-0000-4000-8000-000000000002', 'silent-witness', 'Silent Witness', 'The truth has a voice.',
   'A missing witness. A city full of secrets. One detective follows a trail that leads closer to home than he ever imagined.',
   'An investigator returns to the streets where he grew up to find the only witness to a mysterious disappearance. Every answer brings another question, and every familiar face hides a different story. A slow-burning crime drama about memory, responsibility, and the price of silence.',
   array['Crime'], date '2026-01-01', 106, '16+', '/assets/silent-witness.jpg', '/assets/silent-witness.jpg', true, false, 2),
  ('aa000000-0000-4000-8000-000000000003', 'the-road-home', 'The Road Home', 'Some journeys bring you back to yourself.',
   'Two friends. One open road. A heartfelt adventure about finding your way back to what really matters.',
   'With a borrowed car and no perfect plan, two lifelong friends leave the city behind. Along the way, unexpected encounters and unfinished conversations turn a simple road trip into a journey of rediscovery. A warm, sunlit celebration of friendship and the many meanings of home.',
   array['Drama'], date '2026-01-01', 102, 'PG', '/assets/road-home.jpg', '/assets/road-home.jpg', true, false, 3)
on conflict (id) do nothing;
update public.films set is_featured = true where slug = 'the-last-light' and not exists (select 1 from public.films where is_featured);

grant execute on function public.admin_dashboard_stats() to authenticated;
