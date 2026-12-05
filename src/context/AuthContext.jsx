import { createContext, useContext, useEffect, useState, useMemo, useCallback } from "react";
import supabase from "../supabase/SupabaseClient";
import { saveCache, readCache, clearAllCache } from "../offline/cache";

export const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);

  // Standalone profile fetcher with safe error handling
  const fetchProfile = useCallback(async (userId, userObj) => {
    if (!userId) {
      setProfile(null);
      return null;
    }

    const metaRole = userObj?.user_metadata?.role || "CASHIER";
    const metaBizId = userObj?.user_metadata?.business_id || null;
    const fallback = {
      id: userId,
      email: userObj?.email,
      role: metaRole,
      business_id: metaBizId,
    };

    // The profile saved on this device from the last time we were online
    const cachedProfile = readCache(`profile:${userId}`);

    // No internet: use the saved profile straight away (no waiting)
    if (!navigator.onLine && cachedProfile) {
      setProfile(cachedProfile);
      return cachedProfile;
    }

    try {
      const { data, error } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", userId)
        .maybeSingle();

      if (data && !error) {
        saveCache(`profile:${userId}`, data);
        setProfile(data);
        return data;
      }

      // Request failed (e.g. no internet): keep the real role instead of guessing "CASHIER"
      const chosen = error && cachedProfile ? cachedProfile : fallback;
      setProfile(chosen);
      return chosen;
    } catch (err) {
      console.error("Profile exception:", err);
      const chosen = cachedProfile || fallback;
      setProfile(chosen);
      return chosen;
    }
  }, []);

  // Single Auth State Sync Listener
  useEffect(() => {
    let mounted = true;

    // 0. Opened with no internet: use the login saved on this device (skip waiting for the server)
    const cachedUser = readCache("user");
    const startedOffline = !navigator.onLine && !!cachedUser;

    if (startedOffline) {
      setUser(cachedUser);
      fetchProfile(cachedUser.id, cachedUser).finally(() => {
        if (mounted) setLoading(false);
      });
    }

    // 1. Initial Session Hydration from LocalStorage
    supabase.auth.getSession().then(({ data: { session: initialSession } }) => {
      if (!mounted) return;
      if (startedOffline && !initialSession) return; // keep the saved login

      setSession(initialSession);
      const currentUser = initialSession?.user ?? null;
      setUser(currentUser);
      if (currentUser) saveCache("user", currentUser);

      if (currentUser) {
        fetchProfile(currentUser.id, currentUser).finally(() => {
          if (mounted) setLoading(false);
        });
      } else {
        setLoading(false);
      }
    });

    // 2. Realtime Auth State Changes (Login / Logout)
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, currentSession) => {
      if (!mounted) return;

      // No internet and the session could not refresh: stay logged in with the saved login
      if (!currentSession && _event !== "SIGNED_OUT" && !navigator.onLine && readCache("user")) {
        return;
      }

      if (_event === "SIGNED_OUT") clearAllCache();

      setSession(currentSession);
      const currentUser = currentSession?.user ?? null;
      setUser(currentUser);
      if (currentUser) saveCache("user", currentUser);

      if (currentUser) {
        fetchProfile(currentUser.id, currentUser).finally(() => {
          if (mounted) setLoading(false);
        });
      } else {
        setProfile(null);
        setLoading(false);
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [fetchProfile]);

  const refreshProfile = useCallback(() => {
    if (user?.id) {
      return fetchProfile(user.id, user);
    }
  }, [user, fetchProfile]);

  const role = profile?.role || user?.user_metadata?.role || "CASHIER";
  const businessId = profile?.business_id || user?.user_metadata?.business_id || null;

  const value = useMemo(
    () => ({
      session,
      user,
      profile,
      role,
      businessId,
      loading,
      isOwner: role === "OWNER",
      isManager: role === "MANAGER",
      isCashier: role === "CASHIER",
      refreshProfile,
    }),
    [session, user, profile, role, businessId, loading, refreshProfile]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used inside AuthProvider.");
  }
  return context;
}