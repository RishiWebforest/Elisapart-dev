-- Search (slice 2f; PLAT-37, PLAT-25): the rules on search_documents that hold whatever the service does.

-- German words by their stem and without accents (Müller = Muller, Duschen = Dusche); names and
-- numbers also as plain words.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_ts_config c JOIN pg_namespace n ON n.oid = c.cfgnamespace WHERE n.nspname = 'app' AND c.cfgname = 'de_unaccent') THEN
    CREATE TEXT SEARCH CONFIGURATION app.de_unaccent (COPY = german);
    ALTER TEXT SEARCH CONFIGURATION app.de_unaccent ALTER MAPPING FOR hword, hword_part, word WITH unaccent, german_stem;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_ts_config c JOIN pg_namespace n ON n.oid = c.cfgnamespace WHERE n.nspname = 'app' AND c.cfgname = 'simple_unaccent') THEN
    CREATE TEXT SEARCH CONFIGURATION app.simple_unaccent (COPY = simple);
    ALTER TEXT SEARCH CONFIGURATION app.simple_unaccent ALTER MAPPING FOR hword, hword_part, word WITH unaccent, simple;
  END IF;
END
$$;

-- The search vector of a row: number and title first, then the subtitle, then the body; German stems
-- and plain words. Written by trigger, so every writer gets the same.
CREATE OR REPLACE FUNCTION app.search_documents_vector() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.tsv :=
    setweight(to_tsvector('app.de_unaccent', coalesce(NEW.process_number, '') || ' ' || NEW.title), 'A') ||
    setweight(to_tsvector('app.simple_unaccent', coalesce(NEW.process_number, '') || ' ' || NEW.title), 'A') ||
    setweight(to_tsvector('app.de_unaccent', coalesce(NEW.subtitle, '')), 'B') ||
    setweight(to_tsvector('app.simple_unaccent', coalesce(NEW.subtitle, '')), 'B') ||
    setweight(to_tsvector('app.de_unaccent', NEW.body), 'C') ||
    setweight(to_tsvector('app.simple_unaccent', NEW.body), 'D');
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS search_documents_vector ON search_documents;
CREATE TRIGGER search_documents_vector BEFORE INSERT OR UPDATE ON search_documents
  FOR EACH ROW EXECUTE FUNCTION app.search_documents_vector();

-- A row is a copy for finding records, never the record. Everyone reads the group's rows and those of
-- their hotels (the service narrows further and checks every hit by its record's own rule); a group
-- row is written at group level, a hotel's in that hotel.
ALTER TABLE search_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS search_documents_read ON search_documents;
CREATE POLICY search_documents_read ON search_documents FOR SELECT
  USING (unit_id IS NULL OR app.unit_in_scope(unit_id));
DROP POLICY IF EXISTS search_documents_write ON search_documents;
CREATE POLICY search_documents_write ON search_documents FOR ALL
  USING (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END)
  WITH CHECK (CASE WHEN unit_id IS NULL THEN app.group_level() ELSE app.unit_in_scope(unit_id) END);
