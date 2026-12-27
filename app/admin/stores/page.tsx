"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Database,
  Eye,
  EyeOff,
  History,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  X,
  XCircle,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import {
  formatChangeFieldLabel,
  ISSUE_FIELD_LABELS,
  ISSUE_STATUS_LABELS,
  normalizeSourcesText,
  STORE_DATA_ISSUE_FIELDS,
  type AdminHiddenStoreItem,
  type AdminStoreChangeItem,
  type AdminStoreIssueItem,
  type PublicationStatus,
  type StoreDataIssueField,
  type StoreDataIssueStatus,
} from "@/lib/admin-store-management";

interface PublishedStoreSearchItem {
  id: number;
  name: string;
  address: string;
  publication_status: PublicationStatus;
  hours_verified_at: string | null;
  menu_verified_at: string | null;
  updated_at: string;
}

interface PaginationState {
  page: number;
  limit: number;
  total: number;
  hasMore: boolean;
}

const CHANGE_QUICK_FIELDS = [
  { value: "", label: "전체 필드" },
  { value: "publication_status", label: "공개 상태" },
  { value: "business_hours", label: "영업시간" },
  { value: "refill_items", label: "메뉴·가격" },
  { value: "address", label: "주소" },
  { value: "phone_number", label: "전화번호" },
] as const;

const ISSUE_STATUS_TABS: Array<{
  value: "all" | StoreDataIssueStatus;
  label: string;
}> = [
  { value: "open", label: "확인 필요" },
  { value: "resolved", label: "해결됨" },
  { value: "dismissed", label: "기각됨" },
  { value: "all", label: "전체" },
];

function formatDateTime(value: string | null | undefined): string {
  if (!value) {
    return "-";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString("ko-KR", {
    year: "2-digit",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function isSimpleScalar(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function formatScalarValue(value: unknown): string {
  if (value === null || value === undefined || value === "") {
    return "(없음)";
  }
  if (value === "published") {
    return "공개 (published)";
  }
  if (value === "hidden") {
    return "비공개 (hidden)";
  }
  return String(value);
}

function formatJsonPreview(value: unknown): string {
  if (value === null || value === undefined) {
    return "(없음)";
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="divide-y divide-border" aria-busy="true">
      {Array.from({ length: rows }).map((_, index) => (
        <div
          key={index}
          className="flex items-center justify-between gap-4 px-4 py-4"
        >
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3.5 w-80 max-w-full" />
          </div>
          <Skeleton className="h-8 w-24" />
        </div>
      ))}
    </div>
  );
}

export default function AdminStoresPage() {
  const router = useRouter();
  const { toast } = useToast();

  const [adminCheck, setAdminCheck] = useState({
    isAdmin: false,
    loading: true,
  });
  const [activeTab, setActiveTab] = useState<
    "publication" | "issues" | "changes"
  >("publication");

  // 공개 상태 관리
  const [hiddenStores, setHiddenStores] = useState<AdminHiddenStoreItem[]>([]);
  const [hiddenFilter, setHiddenFilter] = useState("");
  const [publishedMatches, setPublishedMatches] = useState<
    PublishedStoreSearchItem[]
  >([]);
  const [hasSearchedPublished, setHasSearchedPublished] = useState(false);
  const [publicationSearch, setPublicationSearch] = useState("");
  const [publicationLoading, setPublicationLoading] = useState(false);
  const [publicationError, setPublicationError] = useState<string | null>(null);

  const [publicationDialog, setPublicationDialog] = useState<{
    open: boolean;
    storeId: number;
    storeName: string;
    nextStatus: PublicationStatus;
  } | null>(null);
  const [publicationReason, setPublicationReason] = useState("");
  const [publicationSources, setPublicationSources] = useState("");
  const [publicationSubmitting, setPublicationSubmitting] = useState(false);

  // 확인 필요 항목
  const [issues, setIssues] = useState<AdminStoreIssueItem[]>([]);
  const [openIssuesCount, setOpenIssuesCount] = useState<number | null>(null);
  const [issuesPagination, setIssuesPagination] = useState<PaginationState>({
    page: 1,
    limit: 20,
    total: 0,
    hasMore: false,
  });
  const [issueStatusFilter, setIssueStatusFilter] = useState<
    "all" | StoreDataIssueStatus
  >("open");
  const [issueFieldFilter, setIssueFieldFilter] = useState<
    "all" | StoreDataIssueField
  >("all");
  const [issueStoreIdFilter, setIssueStoreIdFilter] = useState("");
  const [issuesLoading, setIssuesLoading] = useState(false);
  const [issuesError, setIssuesError] = useState<string | null>(null);

  const [createIssueOpen, setCreateIssueOpen] = useState(false);
  const [newIssueStoreId, setNewIssueStoreId] = useState("");
  const [newIssueField, setNewIssueField] =
    useState<StoreDataIssueField>("business_hours");
  const [newIssueDetail, setNewIssueDetail] = useState("");
  const [newIssueSources, setNewIssueSources] = useState("");
  const [issueSubmitting, setIssueSubmitting] = useState(false);

  const [resolveDialog, setResolveDialog] = useState<{
    issue: AdminStoreIssueItem;
    nextStatus: "resolved" | "dismissed";
  } | null>(null);
  const [resolutionText, setResolutionText] = useState("");

  // 변경 이력
  const [changes, setChanges] = useState<AdminStoreChangeItem[]>([]);
  const [expandedChangeIds, setExpandedChangeIds] = useState<Set<number>>(
    () => new Set(),
  );
  const [changesPagination, setChangesPagination] = useState<PaginationState>({
    page: 1,
    limit: 20,
    total: 0,
    hasMore: false,
  });
  const [changeStoreIdFilter, setChangeStoreIdFilter] = useState("");
  const [changeFieldFilter, setChangeFieldFilter] = useState("");
  const [changeBatchFilter, setChangeBatchFilter] = useState("");
  const [changesLoading, setChangesLoading] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);

  // 조건을 바꾼 뒤 늦게 도착한 이전 응답을 버리기 위한 요청 번호
  const publicationRequest = useRef(0);
  const issuesRequest = useRef(0);
  const changesRequest = useRef(0);

  useEffect(() => {
    const checkAdmin = async () => {
      try {
        const response = await fetch("/api/auth/check-admin");
        const data = await response.json();
        if (!data.success || !data.data?.isAdmin) {
          router.push("/unauthorized");
          return;
        }
        setAdminCheck({ isAdmin: true, loading: false });
      } catch (error) {
        console.error("관리자 권한 확인 오류:", error);
        router.push("/unauthorized");
      }
    };
    checkAdmin();
  }, [router]);

  const loadPublication = useCallback(async (searchValue: string) => {
    const version = ++publicationRequest.current;
    setPublicationLoading(true);
    setPublicationError(null);
    try {
      const params = new URLSearchParams();
      const trimmed = searchValue.trim();
      if (/^[1-9]\d*$/.test(trimmed)) {
        params.set("store_id", trimmed);
      } else if (trimmed.length > 0) {
        params.set("q", trimmed);
      }
      setHasSearchedPublished(trimmed.length > 0);
      const queryString = params.toString();
      const response = await fetch(
        `/api/admin/stores/publication${queryString ? `?${queryString}` : ""}`,
        { cache: "no-store" },
      );
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(
          result.error?.message || "공개 상태 정보를 불러오지 못했습니다.",
        );
      }
      if (version !== publicationRequest.current) {
        return;
      }
      setHiddenStores(result.data.hiddenStores ?? []);
      setPublishedMatches(result.data.publishedMatches ?? []);
    } catch (error) {
      if (version !== publicationRequest.current) {
        return;
      }
      setPublicationError(
        error instanceof Error
          ? error.message
          : "공개 상태 정보를 불러오지 못했습니다.",
      );
    } finally {
      if (version === publicationRequest.current) {
        setPublicationLoading(false);
      }
    }
  }, []);

  const loadIssues = useCallback(
    async (
      page: number,
      status: "all" | StoreDataIssueStatus,
      field: "all" | StoreDataIssueField,
      storeIdRaw: string,
    ) => {
      const version = ++issuesRequest.current;
      setIssuesLoading(true);
      setIssuesError(null);
      try {
        const params = new URLSearchParams({
          page: String(page),
          limit: "20",
          status,
        });
        if (field !== "all") {
          params.set("field", field);
        }
        const trimmedStoreId = storeIdRaw.trim();
        if (trimmedStoreId.length > 0) {
          params.set("store_id", trimmedStoreId);
        }
        const response = await fetch(
          `/api/admin/stores/issues?${params.toString()}`,
          { cache: "no-store" },
        );
        const result = await response.json();
        if (!response.ok || !result.success) {
          throw new Error(
            result.error?.message || "확인 필요 항목을 불러오지 못했습니다.",
          );
        }
        if (status === "open" && field === "all" && !trimmedStoreId) {
          setOpenIssuesCount(result.data.pagination.total);
        }
        if (version !== issuesRequest.current) {
          return;
        }
        setIssues(result.data.issues ?? []);
        setIssuesPagination(result.data.pagination);
      } catch (error) {
        if (version !== issuesRequest.current) {
          return;
        }
        setIssuesError(
          error instanceof Error
            ? error.message
            : "확인 필요 항목을 불러오지 못했습니다.",
        );
      } finally {
        if (version === issuesRequest.current) {
          setIssuesLoading(false);
        }
      }
    },
    [],
  );

  const loadChanges = useCallback(
    async (
      page: number,
      storeIdRaw: string,
      fieldRaw: string,
      batchRaw: string,
    ) => {
      const version = ++changesRequest.current;
      setChangesLoading(true);
      setChangesError(null);
      try {
        const params = new URLSearchParams({
          page: String(page),
          limit: "20",
        });
        if (storeIdRaw.trim()) {
          params.set("store_id", storeIdRaw.trim());
        }
        if (fieldRaw.trim()) {
          params.set("field", fieldRaw.trim());
        }
        if (batchRaw.trim()) {
          params.set("batch", batchRaw.trim());
        }
        const response = await fetch(
          `/api/admin/stores/changes?${params.toString()}`,
          { cache: "no-store" },
        );
        const result = await response.json();
        if (!response.ok || !result.success) {
          throw new Error(
            result.error?.message || "매장 변경 이력을 불러오지 못했습니다.",
          );
        }
        if (version !== changesRequest.current) {
          return;
        }
        setChanges(result.data.changes ?? []);
        setChangesPagination(result.data.pagination);
      } catch (error) {
        if (version !== changesRequest.current) {
          return;
        }
        setChangesError(
          error instanceof Error
            ? error.message
            : "매장 변경 이력을 불러오지 못했습니다.",
        );
      } finally {
        if (version === changesRequest.current) {
          setChangesLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!adminCheck.isAdmin) {
      return;
    }
    loadPublication("");
    loadIssues(1, "open", "all", "");
    loadChanges(1, "", "", "");
  }, [adminCheck.isAdmin, loadChanges, loadIssues, loadPublication]);

  const filteredHiddenStores = useMemo(() => {
    const query = hiddenFilter.trim().toLowerCase();
    if (!query) {
      return hiddenStores;
    }
    return hiddenStores.filter(
      (store) =>
        String(store.id).includes(query) ||
        store.name.toLowerCase().includes(query) ||
        store.address.toLowerCase().includes(query) ||
        store.publication_reason.toLowerCase().includes(query),
    );
  }, [hiddenFilter, hiddenStores]);

  // 매장 행에서 바로 이력 탭 / 이슈 등록으로 점프
  const jumpToStoreChanges = (storeId: number) => {
    const idText = String(storeId);
    setChangeStoreIdFilter(idText);
    setChangeFieldFilter("");
    setChangeBatchFilter("");
    setActiveTab("changes");
    loadChanges(1, idText, "", "");
  };

  const openIssueForStore = (storeId: number) => {
    setNewIssueStoreId(String(storeId));
    setNewIssueField("business_hours");
    setNewIssueDetail("");
    setNewIssueSources("");
    setCreateIssueOpen(true);
  };

  const toggleChangeExpanded = (changeId: number) => {
    setExpandedChangeIds((previous) => {
      const next = new Set(previous);
      if (next.has(changeId)) {
        next.delete(changeId);
      } else {
        next.add(changeId);
      }
      return next;
    });
  };

  const handlePublicationSubmit = async () => {
    if (!publicationDialog) {
      return;
    }
    if (!publicationReason.trim()) {
      toast({
        title: "사유 입력 필요",
        description: "상태 변경 사유를 입력해 주세요.",
        variant: "destructive",
      });
      return;
    }

    setPublicationSubmitting(true);
    try {
      const response = await fetch("/api/admin/stores/publication", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeId: publicationDialog.storeId,
          status: publicationDialog.nextStatus,
          reason: publicationReason.trim(),
          sources: normalizeSourcesText(publicationSources),
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(
          result.error?.message || "공개 상태 변경에 실패했습니다.",
        );
      }

      toast({
        title: "공개 상태 변경 완료",
        description: `${publicationDialog.storeName} (#${publicationDialog.storeId}) 상태를 ${
          publicationDialog.nextStatus === "hidden" ? "비공개" : "공개"
        }(으)로 변경했습니다.`,
      });
      setPublicationDialog(null);
      setPublicationReason("");
      setPublicationSources("");
      await Promise.all([
        loadPublication(publicationSearch),
        loadChanges(
          1,
          changeStoreIdFilter,
          changeFieldFilter,
          changeBatchFilter,
        ),
      ]);
    } catch (error) {
      toast({
        title: "공개 상태 변경 실패",
        description:
          error instanceof Error
            ? error.message
            : "잠시 후 다시 시도해 주세요.",
        variant: "destructive",
      });
    } finally {
      setPublicationSubmitting(false);
    }
  };

  const handleCreateIssue = async () => {
    setIssueSubmitting(true);
    try {
      const response = await fetch("/api/admin/stores/issues", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeId: Number(newIssueStoreId.trim()),
          field: newIssueField,
          detail: newIssueDetail.trim(),
          sources: normalizeSourcesText(newIssueSources),
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(
          result.error?.message || "확인 필요 항목 등록에 실패했습니다.",
        );
      }
      toast({
        title: "확인 필요 항목 등록 완료",
        description: `매장 #${result.data.store_id} 항목이 등록되었습니다.`,
      });
      setCreateIssueOpen(false);
      setNewIssueStoreId("");
      setNewIssueDetail("");
      setNewIssueSources("");
      setActiveTab("issues");
      await loadIssues(
        1,
        issueStatusFilter,
        issueFieldFilter,
        issueStoreIdFilter,
      );
    } catch (error) {
      toast({
        title: "등록 실패",
        description:
          error instanceof Error ? error.message : "입력값을 확인해 주세요.",
        variant: "destructive",
      });
    } finally {
      setIssueSubmitting(false);
    }
  };

  const handleUpdateIssueStatus = async (
    issueId: number,
    status: StoreDataIssueStatus,
    resolution: string | null,
  ) => {
    setIssueSubmitting(true);
    try {
      const response = await fetch(`/api/admin/stores/issues/${issueId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, resolution }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(
          result.error?.message || "확인 필요 항목 상태 변경에 실패했습니다.",
        );
      }
      toast({
        title: "항목 상태 변경 완료",
        description: `항목 #${issueId}을(를) '${ISSUE_STATUS_LABELS[status]}' 상태로 변경했습니다.`,
      });
      setResolveDialog(null);
      setResolutionText("");
      await loadIssues(
        issuesPagination.page,
        issueStatusFilter,
        issueFieldFilter,
        issueStoreIdFilter,
      );
    } catch (error) {
      toast({
        title: "상태 변경 실패",
        description:
          error instanceof Error
            ? error.message
            : "잠시 후 다시 시도해 주세요.",
        variant: "destructive",
      });
    } finally {
      setIssueSubmitting(false);
    }
  };

  if (adminCheck.loading) {
    return (
      <div className="min-h-screen bg-muted/30">
        <div className="mx-auto max-w-6xl px-4 py-6 space-y-6">
          <Skeleton className="h-8 w-56" />
          <div className="grid gap-3 sm:grid-cols-3">
            <Skeleton className="h-20 rounded-xl" />
            <Skeleton className="h-20 rounded-xl" />
            <Skeleton className="h-20 rounded-xl" />
          </div>
          <Skeleton className="h-80 rounded-xl" />
        </div>
      </div>
    );
  }

  if (!adminCheck.isAdmin) {
    return null;
  }

  return (
    <div className="min-h-screen bg-muted/30 pb-6">
      {/* 상단 내비게이션 헤더 */}
      <header className="border-b border-border bg-background">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4">
          <div className="min-w-0">
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              지도로 돌아가기
            </Link>
            <h1 className="mt-1 flex items-center gap-2 text-xl font-bold tracking-tight sm:text-2xl">
              <Database className="h-5 w-5 text-primary" aria-hidden="true" />
              매장 데이터 관리
            </h1>
          </div>
          <nav
            aria-label="관리자 메뉴"
            className="flex flex-wrap items-center gap-2"
          >
            <Button asChild variant="ghost" size="sm">
              <Link href="/admin/announcements">공지사항</Link>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link href="/admin/contacts">문의</Link>
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link href="/admin/reviews">리뷰</Link>
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setNewIssueStoreId("");
                setNewIssueField("business_hours");
                setNewIssueDetail("");
                setNewIssueSources("");
                setCreateIssueOpen(true);
              }}
            >
              <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
              확인 항목 등록
            </Button>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pt-6 space-y-6">
        {/* 클릭 연동 현황 요약 스트립 (탭 전환 역할 겸용) */}
        <section
          aria-label="운영 현황 및 작업 전환"
          className="grid gap-3 sm:grid-cols-3"
          role="tablist"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "publication"}
            onClick={() => setActiveTab("publication")}
            className={`group flex items-center justify-between rounded-xl border bg-background px-4 py-3 sm:py-4 text-left transition-colors ${
              activeTab === "publication"
                ? "border-primary ring-1 ring-primary/20"
                : "border-border hover:border-foreground/25"
            }`}
          >
            <div>
              <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                비공개 매장 관리
              </span>
              <p className="mt-1 text-2xl font-bold tabular-nums">
                {hiddenStores.length}
                <span className="ml-1 text-sm font-normal text-muted-foreground">
                  건
                </span>
              </p>
            </div>
            <Badge
              variant={activeTab === "publication" ? "default" : "secondary"}
            >
              공개 전환
            </Badge>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "issues"}
            onClick={() => setActiveTab("issues")}
            className={`group flex items-center justify-between rounded-xl border bg-background px-4 py-3 sm:py-4 text-left transition-colors ${
              activeTab === "issues"
                ? "border-primary ring-1 ring-primary/20"
                : "border-border hover:border-foreground/25"
            }`}
          >
            <div>
              <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />
                확인 필요 항목
              </span>
              <p className="mt-1 text-2xl font-bold tabular-nums">
                {openIssuesCount ?? issuesPagination.total}
                <span className="ml-1 text-sm font-normal text-muted-foreground">
                  건 대기
                </span>
              </p>
            </div>
            <Badge variant={activeTab === "issues" ? "default" : "secondary"}>
              검토·해결
            </Badge>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "changes"}
            onClick={() => setActiveTab("changes")}
            className={`group flex items-center justify-between rounded-xl border bg-background px-4 py-3 sm:py-4 text-left transition-colors ${
              activeTab === "changes"
                ? "border-primary ring-1 ring-primary/20"
                : "border-border hover:border-foreground/25"
            }`}
          >
            <div>
              <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <History className="h-3.5 w-3.5" aria-hidden="true" />
                매장 변경 이력
              </span>
              <p className="mt-1 text-2xl font-bold tabular-nums">
                {changesPagination.total}
                <span className="ml-1 text-sm font-normal text-muted-foreground">
                  건 기록
                </span>
              </p>
            </div>
            <Badge variant={activeTab === "changes" ? "default" : "secondary"}>
              이력 비교
            </Badge>
          </button>
        </section>

        {/* 탭 1: 공개 상태 관리 */}
        {activeTab === "publication" && (
          <div className="space-y-6">
            {/* 공개 매장 검색 패널 */}
            <section className="rounded-xl border border-border bg-background">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4">
                <div>
                  <h2 className="text-base font-semibold">
                    공개 매장 찾아 비공개 전환
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    매장 ID, 상호명 또는 주소로 현재 공개 중인 매장을 찾습니다.
                  </p>
                </div>
                <form
                  className="flex w-full flex-wrap items-center gap-2 sm:w-auto"
                  onSubmit={(event) => {
                    event.preventDefault();
                    loadPublication(publicationSearch);
                  }}
                >
                  <div className="relative min-w-[240px] flex-1 sm:w-72">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      value={publicationSearch}
                      onChange={(event) =>
                        setPublicationSearch(event.target.value)
                      }
                      placeholder="ID, 상호명, 주소 검색"
                      className="pl-9"
                      aria-label="공개 매장 검색"
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={publicationLoading}>
                    검색
                  </Button>
                  {hasSearchedPublished && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setPublicationSearch("");
                        loadPublication("");
                      }}
                    >
                      초기화
                    </Button>
                  )}
                </form>
              </div>

              {hasSearchedPublished && (
                <div>
                  {publicationLoading ? (
                    <ListSkeleton rows={3} />
                  ) : publishedMatches.length === 0 ? (
                    <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                      검색 조건과 일치하는 공개 매장이 없습니다.
                    </p>
                  ) : (
                    <div className="divide-y divide-border">
                      {publishedMatches.map((store) => (
                        <div
                          key={store.id}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/40"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-medium text-muted-foreground tabular-nums">
                                #{store.id}
                              </span>
                              <span className="font-semibold">
                                {store.name}
                              </span>
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                                공개
                              </span>
                            </div>
                            <p className="mt-1 truncate text-sm text-muted-foreground">
                              {store.address}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => jumpToStoreChanges(store.id)}
                            >
                              이력
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => openIssueForStore(store.id)}
                            >
                              이슈
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="border-destructive/40 text-destructive hover:bg-destructive hover:text-destructive-foreground"
                              onClick={() => {
                                setPublicationReason("");
                                setPublicationSources("");
                                setPublicationDialog({
                                  open: true,
                                  storeId: store.id,
                                  storeName: store.name,
                                  nextStatus: "hidden",
                                });
                              }}
                            >
                              <EyeOff
                                className="mr-1 h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              비공개 전환
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>

            {publicationError && (
              <Alert variant="destructive">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                <AlertDescription>{publicationError}</AlertDescription>
              </Alert>
            )}

            {/* 비공개 매장 목록 (실시간 필터 지원) */}
            <section className="rounded-xl border border-border bg-background">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold">비공개 매장 목록</h2>
                  <Badge variant="secondary" className="tabular-nums">
                    {filteredHiddenStores.length} / {hiddenStores.length}
                  </Badge>
                </div>
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <div className="relative min-w-[200px] flex-1 sm:w-64">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      value={hiddenFilter}
                      onChange={(event) => setHiddenFilter(event.target.value)}
                      placeholder="목록 내 ID·상호·사유 필터"
                      className="pl-9 pr-8"
                      aria-label="비공개 목록 필터"
                    />
                    {hiddenFilter && (
                      <button
                        type="button"
                        onClick={() => setHiddenFilter("")}
                        aria-label="필터 지우기"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => loadPublication(publicationSearch)}
                    disabled={publicationLoading}
                  >
                    <RefreshCw
                      className="mr-1 h-3.5 w-3.5"
                      aria-hidden="true"
                    />
                    새로고침
                  </Button>
                </div>
              </div>

              {publicationLoading ? (
                <ListSkeleton rows={5} />
              ) : filteredHiddenStores.length === 0 ? (
                <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                  {hiddenFilter
                    ? "필터 조건과 일치하는 비공개 매장이 없습니다."
                    : "현재 비공개 처리된 매장이 없습니다."}
                </p>
              ) : (
                <div className="divide-y divide-border">
                  {filteredHiddenStores.map((store) => (
                    <div
                      key={store.id}
                      className="flex flex-wrap items-start justify-between gap-3 px-4 py-4 transition-colors hover:bg-muted/40"
                    >
                      <div className="w-full min-w-0 space-y-1 sm:w-auto sm:flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-medium text-muted-foreground tabular-nums">
                            #{store.id}
                          </span>
                          <span className="font-semibold">{store.name}</span>
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-1 text-xs font-medium text-red-700">
                            <span className="h-1.5 w-1.5 rounded-full bg-red-600" />
                            비공개
                          </span>
                          {store.hidden_at && (
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {formatDateTime(store.hidden_at)}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {store.address}
                        </p>
                        <p className="text-sm leading-relaxed text-foreground/90">
                          {store.publication_reason}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => jumpToStoreChanges(store.id)}
                        >
                          이력
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => openIssueForStore(store.id)}
                        >
                          이슈
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setPublicationReason("");
                            setPublicationSources("");
                            setPublicationDialog({
                              open: true,
                              storeId: store.id,
                              storeName: store.name,
                              nextStatus: "published",
                            });
                          }}
                        >
                          <Eye
                            className="mr-1 h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                          재공개
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* 탭 2: 확인 필요 항목 */}
        {activeTab === "issues" && (
          <section className="rounded-xl border border-border bg-background">
            {/* 원클릭 상태 필터 + 보조 필터 바 */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4">
              <div className="flex flex-wrap items-center gap-2">
                {ISSUE_STATUS_TABS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => {
                      setIssueStatusFilter(item.value);
                      loadIssues(
                        1,
                        item.value,
                        issueFieldFilter,
                        issueStoreIdFilter,
                      );
                    }}
                    className={`rounded-full px-3 py-2 text-xs font-medium transition-colors ${
                      issueStatusFilter === item.value
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={issueFieldFilter}
                  onValueChange={(value) => {
                    const next = value as "all" | StoreDataIssueField;
                    setIssueFieldFilter(next);
                    loadIssues(1, issueStatusFilter, next, issueStoreIdFilter);
                  }}
                >
                  <SelectTrigger
                    className="h-9 w-36 text-xs"
                    aria-label="항목 필터"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">전체 항목</SelectItem>
                    {STORE_DATA_ISSUE_FIELDS.map((field) => (
                      <SelectItem key={field} value={field}>
                        {ISSUE_FIELD_LABELS[field]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Input
                  value={issueStoreIdFilter}
                  onChange={(event) =>
                    setIssueStoreIdFilter(event.target.value)
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      loadIssues(
                        1,
                        issueStatusFilter,
                        issueFieldFilter,
                        issueStoreIdFilter,
                      );
                    }
                  }}
                  placeholder="매장 ID"
                  className="h-9 w-28 text-xs"
                  aria-label="이슈 매장 ID 필터"
                />

                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    loadIssues(
                      1,
                      issueStatusFilter,
                      issueFieldFilter,
                      issueStoreIdFilter,
                    )
                  }
                  disabled={issuesLoading}
                >
                  조회
                </Button>
              </div>
            </div>

            {issuesError && (
              <div className="px-4 pt-4">
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  <AlertDescription>{issuesError}</AlertDescription>
                </Alert>
              </div>
            )}

            {issuesLoading ? (
              <ListSkeleton rows={4} />
            ) : issues.length === 0 ? (
              <div className="px-4 py-6 text-center">
                <p className="text-sm text-muted-foreground">
                  조건에 맞는 확인 필요 항목이 없습니다.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-3"
                  onClick={() => setCreateIssueOpen(true)}
                >
                  <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />새
                  확인 항목 등록
                </Button>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {issues.map((issue) => (
                  <div
                    key={issue.id}
                    className="flex flex-wrap items-start justify-between gap-3 px-4 py-4 transition-colors hover:bg-muted/40"
                  >
                    <div className="w-full min-w-0 space-y-1 sm:w-auto sm:flex-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs text-muted-foreground tabular-nums">
                          #{issue.id}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium ${
                            issue.status === "open"
                              ? "bg-amber-50 text-amber-800"
                              : issue.status === "resolved"
                                ? "bg-emerald-50 text-emerald-700"
                                : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {ISSUE_STATUS_LABELS[issue.status]}
                        </span>
                        <Badge variant="secondary" className="font-normal">
                          {ISSUE_FIELD_LABELS[issue.field]}
                        </Badge>
                        <span className="font-semibold">
                          {issue.store?.name ?? `매장 #${issue.store_id}`}
                        </span>
                        <span className="font-mono text-xs text-muted-foreground tabular-nums">
                          (매장 #{issue.store_id})
                        </span>
                        {issue.store?.publication_status === "hidden" && (
                          <Badge variant="outline" className="text-xs">
                            비공개
                          </Badge>
                        )}
                        <span className="text-xs text-muted-foreground tabular-nums">
                          · {formatDateTime(issue.created_at)}
                        </span>
                      </div>

                      <p className="whitespace-pre-wrap text-sm leading-relaxed">
                        {issue.detail}
                      </p>

                      {issue.sources.length > 0 && (
                        <p className="break-all text-xs text-muted-foreground">
                          출처: {issue.sources.join(", ")}
                        </p>
                      )}

                      {issue.resolution && (
                        <p className="rounded-md bg-muted/60 px-3 py-2 text-xs text-foreground/90">
                          <span className="font-semibold">처리 근거: </span>
                          {issue.resolution}
                          {issue.resolved_at && (
                            <span className="ml-2 text-muted-foreground tabular-nums">
                              ({formatDateTime(issue.resolved_at)})
                            </span>
                          )}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => jumpToStoreChanges(issue.store_id)}
                      >
                        이력
                      </Button>
                      {issue.status === "open" ? (
                        <>
                          <Button
                            size="sm"
                            onClick={() => {
                              setResolutionText("");
                              setResolveDialog({
                                issue,
                                nextStatus: "resolved",
                              });
                            }}
                            disabled={issueSubmitting}
                          >
                            <CheckCircle2
                              className="mr-1 h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            해결
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setResolutionText("");
                              setResolveDialog({
                                issue,
                                nextStatus: "dismissed",
                              });
                            }}
                            disabled={issueSubmitting}
                          >
                            <XCircle
                              className="mr-1 h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                            기각
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            handleUpdateIssueStatus(issue.id, "open", null)
                          }
                          disabled={issueSubmitting}
                        >
                          <RotateCcw
                            className="mr-1 h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                          다시 열기
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                총 {issuesPagination.total}건 · 페이지 {issuesPagination.page}
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={issuesLoading || issuesPagination.page <= 1}
                  onClick={() =>
                    loadIssues(
                      issuesPagination.page - 1,
                      issueStatusFilter,
                      issueFieldFilter,
                      issueStoreIdFilter,
                    )
                  }
                >
                  이전
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={issuesLoading || !issuesPagination.hasMore}
                  onClick={() =>
                    loadIssues(
                      issuesPagination.page + 1,
                      issueStatusFilter,
                      issueFieldFilter,
                      issueStoreIdFilter,
                    )
                  }
                >
                  다음
                </Button>
              </div>
            </div>
          </section>
        )}

        {/* 탭 3: 변경 이력 */}
        {activeTab === "changes" && (
          <section className="rounded-xl border border-border bg-background">
            <div className="space-y-3 border-b border-border px-4 py-4">
              {/* 원클릭 주요 필드 칩 */}
              <div className="flex flex-wrap items-center gap-2">
                {CHANGE_QUICK_FIELDS.map((chip) => (
                  <button
                    key={chip.value || "all"}
                    type="button"
                    onClick={() => {
                      setChangeFieldFilter(chip.value);
                      loadChanges(
                        1,
                        changeStoreIdFilter,
                        chip.value,
                        changeBatchFilter,
                      );
                    }}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                      changeFieldFilter === chip.value
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  loadChanges(
                    1,
                    changeStoreIdFilter,
                    changeFieldFilter,
                    changeBatchFilter,
                  );
                }}
              >
                <Input
                  value={changeStoreIdFilter}
                  onChange={(event) =>
                    setChangeStoreIdFilter(event.target.value)
                  }
                  placeholder="매장 ID (예: 2267)"
                  className="h-9 w-36 text-xs"
                  aria-label="변경 이력 매장 ID"
                />
                <Input
                  value={changeBatchFilter}
                  onChange={(event) => setChangeBatchFilter(event.target.value)}
                  placeholder="배치명 필터 (예: store-refresh:...)"
                  className="h-9 min-w-[200px] flex-1 text-xs"
                  aria-label="변경 이력 배치명"
                />
                <Button type="submit" size="sm" disabled={changesLoading}>
                  조회
                </Button>
                {(changeStoreIdFilter ||
                  changeFieldFilter ||
                  changeBatchFilter) && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setChangeStoreIdFilter("");
                      setChangeFieldFilter("");
                      setChangeBatchFilter("");
                      loadChanges(1, "", "", "");
                    }}
                  >
                    초기화
                  </Button>
                )}
              </form>
            </div>

            {changesError && (
              <div className="px-4 pt-4">
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  <AlertDescription>{changesError}</AlertDescription>
                </Alert>
              </div>
            )}

            {changesLoading ? (
              <ListSkeleton rows={5} />
            ) : changes.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                조건에 맞는 변경 이력이 없습니다.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {changes.map((change) => {
                  const simpleDiff =
                    isSimpleScalar(change.old_value) &&
                    isSimpleScalar(change.new_value);
                  const isExpanded = expandedChangeIds.has(change.id);

                  return (
                    <div
                      key={change.id}
                      className="space-y-2 px-4 py-4 transition-colors hover:bg-muted/30"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs text-muted-foreground tabular-nums">
                            #{change.store_id}
                          </span>
                          <span className="font-semibold">
                            {change.store?.name ?? `매장 #${change.store_id}`}
                          </span>
                          <Badge
                            variant="secondary"
                            title={change.field}
                            className="font-normal"
                          >
                            {formatChangeFieldLabel(change.field)}
                          </Badge>
                          {change.batch && (
                            <span className="font-mono text-xs text-muted-foreground">
                              {change.batch}
                            </span>
                          )}
                        </div>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {formatDateTime(change.changed_at)}
                        </span>
                      </div>

                      {simpleDiff ? (
                        <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/50 px-3 py-2 text-sm">
                          <span className="text-muted-foreground line-through">
                            {formatScalarValue(change.old_value)}
                          </span>
                          <ArrowRight
                            className="h-3.5 w-3.5 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <span className="font-medium text-foreground">
                            {formatScalarValue(change.new_value)}
                          </span>
                        </div>
                      ) : (
                        <div>
                          <button
                            type="button"
                            onClick={() => toggleChangeExpanded(change.id)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                            aria-expanded={isExpanded}
                          >
                            {isExpanded ? (
                              <>
                                JSON 상세 비교 접기
                                <ChevronUp className="h-3.5 w-3.5" />
                              </>
                            ) : (
                              <>
                                JSON 상세 비교 펼치기
                                <ChevronDown className="h-3.5 w-3.5" />
                              </>
                            )}
                          </button>
                          {isExpanded && (
                            <div className="mt-2 grid gap-2 md:grid-cols-2">
                              <div className="rounded-md border border-border bg-muted/40 p-3">
                                <p className="mb-1 text-xs font-medium text-muted-foreground">
                                  이전 값
                                </p>
                                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-xs">
                                  {formatJsonPreview(change.old_value)}
                                </pre>
                              </div>
                              <div className="rounded-md border border-border bg-muted/40 p-3">
                                <p className="mb-1 text-xs font-medium text-muted-foreground">
                                  이후 값
                                </p>
                                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-xs">
                                  {formatJsonPreview(change.new_value)}
                                </pre>
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {(change.note || change.sources.length > 0) && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          {change.note && <span>메모: {change.note}</span>}
                          {change.sources.length > 0 && (
                            <span className="break-all">
                              출처: {change.sources.join(", ")}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                총 {changesPagination.total}건 · 페이지 {changesPagination.page}
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={changesLoading || changesPagination.page <= 1}
                  onClick={() =>
                    loadChanges(
                      changesPagination.page - 1,
                      changeStoreIdFilter,
                      changeFieldFilter,
                      changeBatchFilter,
                    )
                  }
                >
                  이전
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={changesLoading || !changesPagination.hasMore}
                  onClick={() =>
                    loadChanges(
                      changesPagination.page + 1,
                      changeStoreIdFilter,
                      changeFieldFilter,
                      changeBatchFilter,
                    )
                  }
                >
                  다음
                </Button>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* 공개 상태 변경 다이얼로그 */}
      <Dialog
        open={publicationDialog !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPublicationDialog(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {publicationDialog?.nextStatus === "hidden"
                ? "매장 비공개 전환"
                : "매장 재공개"}
            </DialogTitle>
            <DialogDescription>
              {publicationDialog?.storeName} (#{publicationDialog?.storeId})의
              공개 상태를 변경합니다. 변경 근거는 변경 이력에 자동 기록됩니다.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="publication-reason">변경 사유 (필수)</Label>
              <Textarea
                id="publication-reason"
                value={publicationReason}
                onChange={(event) => setPublicationReason(event.target.value)}
                placeholder="예: 2026-12-19 사업자 폐업 확인 및 네이버·카카오 지도 미존재"
                rows={3}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="publication-sources">
                근거 출처 (선택, 줄바꿈으로 구분)
              </Label>
              <Textarea
                id="publication-sources"
                value={publicationSources}
                onChange={(event) => setPublicationSources(event.target.value)}
                placeholder="https://example.com/source"
                rows={2}
                className="mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setPublicationDialog(null)}
              disabled={publicationSubmitting}
            >
              취소
            </Button>
            <Button
              type="button"
              variant={
                publicationDialog?.nextStatus === "hidden"
                  ? "destructive"
                  : "default"
              }
              onClick={handlePublicationSubmit}
              disabled={publicationSubmitting || !publicationReason.trim()}
            >
              {publicationSubmitting ? "처리 중..." : "변경 적용"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 확인 필요 항목 등록 다이얼로그 */}
      <Dialog open={createIssueOpen} onOpenChange={setCreateIssueOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>확인 필요 항목 등록</DialogTitle>
            <DialogDescription>
              전화 확인이나 추가 출처 검토가 필요한 매장 항목을 기록합니다.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="new-issue-store-id">매장 ID (필수)</Label>
              <Input
                id="new-issue-store-id"
                value={newIssueStoreId}
                onChange={(event) => setNewIssueStoreId(event.target.value)}
                placeholder="예: 2267"
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="new-issue-field">항목</Label>
              <Select
                value={newIssueField}
                onValueChange={(value) =>
                  setNewIssueField(value as StoreDataIssueField)
                }
              >
                <SelectTrigger id="new-issue-field" className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STORE_DATA_ISSUE_FIELDS.map((field) => (
                    <SelectItem key={field} value={field}>
                      {ISSUE_FIELD_LABELS[field]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="new-issue-detail">확인 필요 내용 (필수)</Label>
              <Textarea
                id="new-issue-detail"
                value={newIssueDetail}
                onChange={(event) => setNewIssueDetail(event.target.value)}
                placeholder="예: 주말 브레이크타임 및 라스트오더 전화 확인 필요"
                rows={3}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="new-issue-sources">
                참고 출처 (선택, 줄바꿈으로 구분)
              </Label>
              <Textarea
                id="new-issue-sources"
                value={newIssueSources}
                onChange={(event) => setNewIssueSources(event.target.value)}
                placeholder="https://example.com/source"
                rows={2}
                className="mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCreateIssueOpen(false)}
              disabled={issueSubmitting}
            >
              취소
            </Button>
            <Button
              type="button"
              onClick={handleCreateIssue}
              disabled={
                issueSubmitting ||
                !newIssueStoreId.trim() ||
                !newIssueDetail.trim()
              }
            >
              {issueSubmitting ? "등록 중..." : "등록"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 확인 필요 항목 해결/기각 다이얼로그 */}
      <Dialog
        open={resolveDialog !== null}
        onOpenChange={(open) => {
          if (!open) {
            setResolveDialog(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {resolveDialog?.nextStatus === "resolved"
                ? "확인 필요 항목 해결 처리"
                : "확인 필요 항목 기각"}
            </DialogTitle>
            <DialogDescription>
              항목 #{resolveDialog?.issue.id} (
              {resolveDialog?.issue.store?.name ??
                `매장 #${resolveDialog?.issue.store_id}`}
              )의 처리 근거를 입력해 주세요.
            </DialogDescription>
          </DialogHeader>
          <div>
            <Label htmlFor="issue-resolution">처리 근거 (필수)</Label>
            <Textarea
              id="issue-resolution"
              value={resolutionText}
              onChange={(event) => setResolutionText(event.target.value)}
              placeholder="예: 매장 전화 확인 후 영업시간 반영 완료"
              rows={3}
              className="mt-1"
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setResolveDialog(null)}
              disabled={issueSubmitting}
            >
              취소
            </Button>
            <Button
              type="button"
              onClick={() => {
                if (resolveDialog) {
                  handleUpdateIssueStatus(
                    resolveDialog.issue.id,
                    resolveDialog.nextStatus,
                    resolutionText.trim(),
                  );
                }
              }}
              disabled={issueSubmitting || !resolutionText.trim()}
            >
              {issueSubmitting ? "처리 중..." : "확정"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
