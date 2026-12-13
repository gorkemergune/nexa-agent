-- PLAN.md §3 şemasına ek: yeni Supabase projelerinde tablolar Data API rollerine
-- kendiliğinden açılmıyor ("permission denied for table ..."). RLS yine yazmayı
-- slot sahibine kısıtlar; bu satırlar yalnız tabloya erişim kapısını açar.

grant usage on schema public to anon, authenticated;

-- Okuma: site kartları (anon) ve daemon (authenticated)
grant select on public.live_slots, public.live_status to anon, authenticated;

-- Yazma: yalnız giriş yapmış üye, yalnız live_status, yalnız insert/update (RLS: kendi slotu)
grant insert, update on public.live_status to authenticated;

-- live_slots'a uygulama rolleri yazamaz; live_status'tan kimse silemez (§3'teki revoke'lar aynen kalır)
revoke insert, update, delete on public.live_status from anon;
revoke delete on public.live_status from authenticated;
revoke insert, update, delete on public.live_slots from anon, authenticated;
