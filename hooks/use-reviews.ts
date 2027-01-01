import {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
} from "react";
import { toast } from "@/components/ui/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useTranslation } from "@/hooks/use-translation";
import { FormattedReview } from "@/types/store";
import {
  readOwnReview,
  reviewRequest,
  type OwnReview,
  type ReviewDraft,
} from "@/lib/own-review";
import { REVIEW_ACCOUNT_MISMATCH } from "@/lib/review-contract";
import { logger } from "@/lib/logger";

interface UseReviewsProps {
  storeId: number;
  refreshVersion: number;
}

function imageCleanupNotice(
  data: { imageCleanup?: { deferred?: boolean; count?: number } } | null,
): string {
  const cleanup = data?.imageCleanup;
  if (
    cleanup?.deferred === true &&
    Number.isSafeInteger(cleanup.count) &&
    (cleanup.count ?? 0) > 0
  ) {
    return ` 삭제한 이미지 ${cleanup.count}개의 파일 정리는 보류되었습니다.`;
  }
  return "";
}

// 같은 계정으로 돌아오더라도 이전 화면에서 시작한 저장을 이어가지 않습니다.
export function useReviewWriteSignal(
  storeId: number,
  userId?: string,
  active = true,
) {
  const signal = useRef<AbortSignal | null>(null);
  useLayoutEffect(() => {
    if (!active) {
      return;
    }
    const controller = new AbortController();
    signal.current = controller.signal;
    return () => controller.abort();
  }, [storeId, userId, active]);
  return signal;
}

async function writeReview(
  storeId: number,
  owner: string,
  original: OwnReview | null,
  draft: ReviewDraft | null,
  signal: AbortSignal,
) {
  const action = !draft ? "삭제" : original ? "수정" : "등록";
  try {
    signal.throwIfAborted();
    const response = await fetch(
      `/api/stores/${storeId}/reviews`,
      reviewRequest(owner, original, draft, signal),
    );
    const data = await response.json().catch(() => null);
    if (signal.aborted) {
      return "cancelled";
    }
    if (response.ok && data?.success === true) {
      toast({
        title: `리뷰 ${action} 완료`,
        description: `리뷰가 ${action}되었습니다.` + imageCleanupNotice(data),
      });
      return "success";
    }
    // Another account's login says nothing about this review's version.
    const conflict =
      response.status === 409 && data?.code !== REVIEW_ACCOUNT_MISMATCH.code;
    toast({
      title: `리뷰 ${action} 실패`,
      description: conflict
        ? "리뷰가 변경되었습니다. 최신 리뷰를 확인해 주세요."
        : typeof data?.error === "string"
          ? data.error
          : "처리 결과를 확인하지 못했습니다. 내 리뷰를 다시 확인해 주세요.",
      variant: "destructive",
    });
    return conflict ? "conflict" : "failed";
  } catch {
    if (!signal.aborted) {
      toast({
        title: `리뷰 ${action} 실패`,
        description:
          "처리 결과를 확인하지 못했습니다. 내 리뷰를 다시 확인해 주세요.",
        variant: "destructive",
      });
    }
    return "failed";
  }
}

type Entry = {
  owner: string | null;
  surface: "inline" | "dialog";
  original: OwnReview | null;
};

// Hold one reservation from the click through lookup and editing. A stale
// callback cannot release the reservation for a different account or store.
export function useReviewEntry(
  storeId: number,
  owner: string | null,
  authLoading: boolean,
  onChanged: () => void,
) {
  const [entry, setEntry] = useState<Entry | null>(null);
  const [pending, setPending] = useState<"read" | "delete" | null>(null);
  const reservation = useRef<AbortController | null>(null);
  const hasDraft = useRef(false);
  const signingOut = useRef(false);
  const session = useReviewWriteSignal(
    storeId,
    owner ?? undefined,
    !authLoading,
  );

  // The editors report after layout effects, so this still holds the closing
  // editor's answer when its account goes away.
  const onDraftChange = useCallback((draft: boolean) => {
    hasDraft.current = draft;
  }, []);
  const onSignOut = useCallback((started: boolean) => {
    signingOut.current = started;
  }, []);

  useLayoutEffect(() => {
    if (
      entry?.owner &&
      entry.owner !== owner &&
      hasDraft.current &&
      !signingOut.current
    ) {
      toast({
        title:
          owner || authLoading
            ? "로그인한 계정이 바뀌어 편집창을 닫았습니다"
            : "로그아웃되어 편집창을 닫았습니다",
        description: "작성 중이던 내용은 화면에서 지웠습니다.",
        // 다른 탭을 보는 동안 사라지지 않도록 직접 닫을 때까지 둡니다.
        duration: Infinity,
      });
    }
  }, [entry, owner, authLoading]);

  useLayoutEffect(() => {
    signingOut.current = false;
    setEntry(null);
    setPending(null);
    return () => {
      reservation.current?.abort();
      reservation.current = null;
    };
  }, [storeId, owner]);

  // Keep an open draft and its reservation during a same-account auth check.
  // A pending lookup or list deletion must not continue across that check.
  useLayoutEffect(() => {
    if (authLoading && !entry) {
      reservation.current?.abort();
      reservation.current = null;
      setPending(null);
    }
  }, [authLoading, entry]);

  function close() {
    reservation.current?.abort();
    reservation.current = null;
    setEntry(null);
    setPending(null);
  }

  async function begin(
    surface: Entry["surface"],
    deleteTarget?: FormattedReview,
  ) {
    if (
      authLoading ||
      reservation.current ||
      !session.current ||
      session.current.aborted
    ) {
      return;
    }
    const request = new AbortController();
    reservation.current = request;
    const { signal } = request;
    if (!owner) {
      if (deleteTarget) {
        return close();
      }
      setEntry({ owner, surface, original: null });
      return;
    }
    setPending(deleteTarget ? "delete" : "read");
    try {
      const original = await readOwnReview(storeId, owner, signal);
      if (signal.aborted) {
        return;
      }
      if (deleteTarget) {
        // The confirmation was for a particular list row, not its replacement.
        if (
          original?.id !== deleteTarget.id ||
          original.updatedAt !== deleteTarget.updatedAt ||
          deleteTarget.user.id !== owner
        ) {
          close();
          toast({
            title: "확인한 리뷰가 변경되었습니다",
            description: "최신 리뷰를 확인한 뒤 다시 시도해 주세요.",
            variant: "destructive",
          });
          onChanged();
          return;
        }
        const result = await writeReview(
          storeId,
          owner,
          original,
          null,
          signal,
        );
        if (signal.aborted) {
          return;
        }
        close();
        if (result === "success" || result === "conflict") {
          onChanged();
        }
        return;
      }
      setPending(null);
      setEntry({ owner, surface, original });
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      close();
      toast({
        title: "내 리뷰를 확인하지 못했습니다",
        description:
          error instanceof Error ? error.message : "다시 시도해 주세요.",
        variant: "destructive",
      });
    }
  }
  return {
    entry: entry?.owner === owner ? entry : null,
    pending,
    begin,
    close,
    onDraftChange,
    onSignOut,
  };
}

export function useReviewWriter(
  storeId: number,
  owner: string | undefined,
  open: boolean,
  original: OwnReview | null | undefined,
) {
  const { loading: authLoading } = useAuth();
  const writeSignal = useReviewWriteSignal(
    storeId,
    owner,
    open && !authLoading,
  );
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<OwnReview | null>();
  const [checking, setChecking] = useState(false);
  const [base, setBase] = useState<OwnReview | null>();
  const previews = useRef(new Set<string>());
  function preview(file: File) {
    const url = URL.createObjectURL(file);
    previews.current.add(url);
    return url;
  }
  function releasePreview(url: string) {
    if (previews.current.delete(url)) {
      URL.revokeObjectURL(url);
    }
  }
  const comparing = useRef(false);
  const blocked = useRef(false);
  useLayoutEffect(() => {
    setConflict(false);
    setLatest(undefined);
    setBase(undefined);
    setChecking(false);
    comparing.current = false;
    blocked.current = false;
    const urls = previews.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, [open, owner, storeId]);

  // An aborted comparison cannot clear its own busy state in finally.
  useLayoutEffect(() => {
    if (authLoading) {
      comparing.current = false;
      setChecking(false);
    }
  }, [authLoading]);

  // Freeze the first snapshot, including an explicit null. Prop updates
  // during a draft never turn a create into an edit or advance its version.
  useLayoutEffect(() => {
    if (open) {
      setBase((previous) => (previous === undefined ? original : previous));
    }
  }, [open, owner, storeId, original]);

  const canWrite =
    open &&
    !authLoading &&
    !!owner &&
    base !== undefined &&
    (!base || base.user.id === owner) &&
    !conflict;
  async function save(draft: ReviewDraft | null, signal: AbortSignal) {
    if (
      !canWrite ||
      !owner ||
      blocked.current ||
      base === undefined ||
      signal.aborted ||
      signal !== writeSignal.current
    ) {
      return false;
    }
    const result = await writeReview(storeId, owner, base, draft, signal);
    if (signal.aborted) {
      return false;
    }
    if (result === "success") {
      blocked.current = true;
    }
    if (result === "conflict") {
      blocked.current = true;
      setConflict(true);
      setLatest(undefined);
    }
    return result === "success";
  }

  async function compare() {
    const signal = writeSignal.current;
    if (
      authLoading ||
      !owner ||
      !conflict ||
      !signal ||
      signal.aborted ||
      comparing.current
    ) {
      return;
    }
    comparing.current = true;
    setChecking(true);
    setLatest(undefined);
    try {
      const current = await readOwnReview(storeId, owner, signal);
      if (!signal.aborted) {
        setLatest(current);
      }
    } catch (error) {
      if (!signal.aborted) {
        toast({
          title: "최신 리뷰를 확인하지 못했습니다. 다시 시도해 주세요.",
          description:
            error instanceof Error &&
            error.message === REVIEW_ACCOUNT_MISMATCH.error
              ? error.message
              : undefined,
          variant: "destructive",
        });
      }
    } finally {
      if (!signal.aborted) {
        comparing.current = false;
        setChecking(false);
      }
    }
  }
  // An explicit choice is required even when only text changed. Do not
  // carry stale attachments or metadata over a concurrent change.
  const canResume =
    !!latest &&
    !!base &&
    base.id === latest.id &&
    (
      [
        "imageUrls",
        "menus",
        "keywords",
        "atmosphere",
        "detailedRatings",
      ] as const
    ).every((key) => JSON.stringify(base[key]) === JSON.stringify(latest[key]));
  function resume() {
    if (
      authLoading ||
      !canResume ||
      !latest ||
      comparing.current ||
      !blocked.current
    ) {
      return;
    }
    setBase(latest);
    blocked.current = false;
    setConflict(false);
    setLatest(undefined);
  }
  return {
    writeSignal,
    preview,
    releasePreview,
    save,
    canWrite,
    conflict,
    latest,
    checking: checking || authLoading,
    compare,
    canResume,
    resume,
  };
}

export const useReviews = ({ storeId, refreshVersion }: UseReviewsProps) => {
  const [reviews, setReviews] = useState<FormattedReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const { user, loading: authLoading } = useAuth();
  const writeSignal = useReviewWriteSignal(storeId, user?.id);
  const activeRead = useRef<AbortController | null>(null);
  const pendingLikes = useRef(new Map<number, AbortController>());
  const [liking, setLiking] = useState<ReadonlySet<number>>(new Set());
  const { t } = useTranslation();

  // 리뷰 목록 조회
  const fetchReviews = useCallback(async () => {
    if (!storeId) {
      return;
    }

    activeRead.current?.abort();
    const controller = new AbortController();
    activeRead.current = controller;
    setLoading(true);
    try {
      const response = await fetch(`/api/stores/${storeId}/reviews`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        return;
      }
      if (response.ok) {
        const data = await response.json();
        if (controller.signal.aborted) {
          return;
        }
        if (!Array.isArray(data.reviews)) {
          throw new Error("Invalid reviews");
        }
        setReviews(data.reviews);
        setLoadFailed(false);
      } else {
        logger.error("리뷰 조회 실패:", response.statusText);
        setLoadFailed(true);
      }
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      logger.error("리뷰 조회 오류:", error);
      setLoadFailed(true);
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [storeId]);

  // 내 리뷰 찾기
  const findMyReview = useCallback(() => {
    if (!user) {
      return null;
    }
    return reviews.find((review) => review.user.id === user.id) || null;
  }, [reviews, user]);

  // 리뷰 좋아요 토글
  const toggleLike = useCallback(
    async (reviewId: number) => {
      if (!user) {
        toast({
          title: t("login_required"),
          description: t("login_required_like"),
          variant: "destructive",
        });
        return false;
      }

      const pending = pendingLikes.current;
      if (pending.has(reviewId)) {
        return false;
      }
      const controller = new AbortController();
      pending.set(reviewId, controller);
      setLiking(new Set(pending.keys()));
      try {
        const response = await fetch(`/api/reviews/${reviewId}/like`, {
          method: "POST",
          signal: controller.signal,
        });

        if (controller.signal.aborted) {
          return false;
        }
        if (response.ok) {
          const data = await response.json();
          if (controller.signal.aborted) {
            return false;
          }
          toast({
            title: data.liked ? t("review_liked") : t("review_unliked"),
            description: data.message,
          });

          // 리뷰 목록 새로고침
          await fetchReviews();
          return true;
        } else {
          const errorData = await response.json();
          if (controller.signal.aborted) {
            return false;
          }
          toast({
            title: "오류 발생",
            description:
              errorData.error || "좋아요 처리 중 오류가 발생했습니다.",
            variant: "destructive",
          });
          return false;
        }
      } catch (error) {
        if (controller.signal.aborted) {
          return false;
        }
        logger.error("좋아요 처리 오류:", error);
        toast({
          title: t("network_error"),
          description: t("network_error"),
          variant: "destructive",
        });
        return false;
      } finally {
        if (!controller.signal.aborted) {
          pending.delete(reviewId);
          setLiking(new Set(pending.keys()));
        }
      }
    },
    [user, fetchReviews, t],
  );

  // 리뷰 신고
  const reportReview = useCallback(
    async (reviewId: number, reason: string, description?: string) => {
      if (!user) {
        toast({
          title: t("login_required"),
          description: t("login_required_report"),
          variant: "destructive",
        });
        return false;
      }

      try {
        const response = await fetch(`/api/reviews/${reviewId}/report`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ reason, description }),
        });

        if (response.ok) {
          const data = await response.json();
          toast({
            title: t("review_reported"),
            description: data.message,
          });
          return true;
        } else {
          const errorData = await response.json();
          toast({
            title: "신고 실패",
            description: errorData.error || "신고 처리 중 오류가 발생했습니다.",
            variant: "destructive",
          });
          return false;
        }
      } catch (error) {
        logger.error("신고 처리 오류:", error);
        toast({
          title: t("network_error"),
          description: t("network_error"),
          variant: "destructive",
        });
        return false;
      }
    },
    [user, t],
  );

  // 컴포넌트 마운트 시 리뷰 조회
  useEffect(() => {
    if (authLoading) {
      return;
    }
    void fetchReviews();
    return () => activeRead.current?.abort();
  }, [authLoading, fetchReviews, refreshVersion, user?.id]);

  useEffect(() => {
    const pending = pendingLikes.current;
    return () => {
      for (const controller of pending.values()) {
        controller.abort();
      }
      pending.clear();
    };
  }, [storeId, user?.id]);

  return {
    reviews,
    loading,
    loadFailed,
    myReview: findMyReview(),
    writeSignal,
    liking,
    actions: {
      fetchReviews,
      toggleLike,
      reportReview,
    },
  };
};
