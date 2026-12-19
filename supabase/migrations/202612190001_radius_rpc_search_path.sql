-- Pin search_path on radius RPC functions so PostGIS and public tables resolve
-- predictably and Supabase Security Advisor does not flag a mutable search_path.
alter function public.get_stores_within_radius(double precision, double precision, double precision) set search_path = public;
alter function public.get_default_recommended_stores(double precision, double precision, double precision) set search_path = public;
