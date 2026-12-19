-- update_store_geom() resolved PostGIS through the caller's search_path, so any
-- stores update issued from a function with an empty search_path (for example
-- set_store_publication) failed with "function st_makepoint does not exist".
alter function public.update_store_geom() set search_path = public;
