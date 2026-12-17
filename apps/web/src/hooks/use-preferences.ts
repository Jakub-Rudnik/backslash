import { Preferences, type PreferencesPatch } from "@backslash/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { cachedPreferences, cachePreferences, migrateLegacyPreferences } from "@/lib/preferences";

const QUERY_KEY = ["preferences"];
const MUTATION_KEY = ["update-preferences"];

function readCache() {
  try {
    return cachedPreferences(localStorage);
  } catch {
    return Preferences.parse({});
  }
}

function writeCache(preferences: Preferences) {
  try {
    cachePreferences(localStorage, preferences);
  } catch {}
}

async function withLegacy(saved: PreferencesPatch) {
  try {
    return await migrateLegacyPreferences(saved, localStorage, api.updatePreferences);
  } catch {
    return saved;
  }
}

async function fetchPreferences() {
  const preferences = Preferences.parse(await withLegacy(await api.preferences()));
  writeCache(preferences);
  return preferences;
}

export function usePreferences() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchPreferences,
    placeholderData: readCache,
    staleTime: Infinity,
  });
  const preferences = query.data ?? readCache();

  const mutation = useMutation({
    mutationKey: MUTATION_KEY,
    mutationFn: api.updatePreferences,
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: QUERY_KEY });
      const next = {
        ...(queryClient.getQueryData<Preferences>(QUERY_KEY) ?? readCache()),
        ...patch,
      };
      queryClient.setQueryData(QUERY_KEY, next);
      writeCache(next);
    },
    onSuccess: (saved) => {
      if (queryClient.isMutating({ mutationKey: MUTATION_KEY }) > 1) return;
      const next = Preferences.parse(saved);
      queryClient.setQueryData(QUERY_KEY, next);
      writeCache(next);
    },
    onError: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });

  return { preferences, update: (patch: PreferencesPatch) => mutation.mutate(patch) };
}
