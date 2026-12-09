import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Plus,
  Trash2,
  Edit2,
  GripVertical,
  Settings2,
  CheckSquare,
  Clock,
  Copy,
  Check,
  Code2,
  X,
  Building2,
} from "lucide-react";
import { DragDropContext, Droppable, Draggable } from "@hello-pangea/dnd";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { StageChecklistDialog } from "@/components/crm/stage-checklist-dialog";
import { StageSlaDialog } from "@/components/crm/stage-sla-dialog";
import { formatSlaDuration } from "@/types/crm-sla";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth-context";
import { useUnit } from "@/lib/unit-context";
import { useActiveCompany } from "@/lib/active-company-context";

export function CrmTab() {
  const { profile } = useAuth();
  const { activeCompanyId } = useActiveCompany();
  const { selectedUnitId } = useUnit();
  const qc = useQueryClient();

  const [newPipelineName, setNewPipelineName] = useState("");
  const [selectedPipelineId, setSelectedPipelineId] = useState<string | null>(null);
  const [deletingPipeline, setDeletingPipeline] = useState<{ id: string; name: string } | null>(
    null,
  );

  // Fetch Pipelines
  const { data: pipelines, isLoading: isLoadingPipelines } = useQuery({
    queryKey: ["pipelines", activeCompanyId],
    enabled: !!activeCompanyId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("pipelines")
        .select("*")
        .eq("company_id", activeCompanyId!)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data;
    },
  });

  const createPipeline = useMutation({
    mutationFn: async (name: string) => {
      if (!activeCompanyId) throw new Error("Empresa não encontrada");
      const { data, error } = await supabase
        .from("pipelines")
        .insert({ name, company_id: activeCompanyId })
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: (data) => {
      toast.success("Funil criado com sucesso!");
      setNewPipelineName("");
      qc.invalidateQueries({ queryKey: ["pipelines"] });
      setSelectedPipelineId(data.id);
    },
    onError: (e) => toast.error("Erro ao criar funil", { description: (e as Error).message }),
  });

  const deletePipeline = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("pipelines").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: (_, id) => {
      toast.success("Funil excluído.");
      qc.invalidateQueries({ queryKey: ["pipelines"] });
      if (selectedPipelineId === id) setSelectedPipelineId(null);
    },
    onError: (e) => toast.error("Erro ao excluir", { description: (e as Error).message }),
  });

  // Ensure we have a pipeline selected if available
  useEffect(() => {
    if (!selectedPipelineId && pipelines && pipelines.length > 0) {
      setSelectedPipelineId(pipelines[0].id);
    }
  }, [selectedPipelineId, pipelines]);

  const effectivePipelineId = selectedPipelineId || pipelines?.[0]?.id || null;
  const selectedPipeline = pipelines?.find((p) => p.id === effectivePipelineId);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Gestão de Funis do CRM (Pipelines)</CardTitle>
          <CardDescription>Crie e gerencie os funis do CRM da sua empresa.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-end gap-3 mb-6">
            <div className="flex-1 space-y-1">
              <label className="text-sm font-medium">Novo Funil</label>
              <Input
                placeholder="Ex: Vendas B2B, Pós-Venda..."
                value={newPipelineName}
                onChange={(e) => setNewPipelineName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newPipelineName) createPipeline.mutate(newPipelineName);
                }}
              />
            </div>
            <Button
              onClick={() => createPipeline.mutate(newPipelineName)}
              disabled={!newPipelineName || createPipeline.isPending}
            >
              <Plus className="mr-2 h-4 w-4" /> Criar
            </Button>
          </div>

          <div className="flex flex-wrap gap-2">
            {isLoadingPipelines ? (
              <span className="text-sm text-muted-foreground">Carregando funis...</span>
            ) : (
              pipelines?.map((p) => (
                <Button
                  key={p.id}
                  variant={effectivePipelineId === p.id ? "default" : "outline"}
                  className="group relative pr-10"
                  onClick={() => setSelectedPipelineId(p.id)}
                >
                  {p.name}
                  <span
                    role="button"
                    tabIndex={0}
                    className="absolute right-2 text-muted-foreground/50 hover:text-destructive opacity-0 group-hover:opacity-100 transition-opacity p-1 cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeletingPipeline(p);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.stopPropagation();
                        setDeletingPipeline(p);
                      }
                    }}
                    title="Excluir funil"
                  >
                    <Trash2 className="h-4 w-4" />
                  </span>
                </Button>
              ))
            )}
          </div>
        </CardContent>
      </Card>

      {selectedPipeline && <PipelineStagesManager pipeline={selectedPipeline} />}

      <AlertDialog
        open={!!deletingPipeline}
        onOpenChange={(open) => !open && setDeletingPipeline(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Excluir Funil do CRM?</AlertDialogTitle>
            <AlertDialogDescription>
              Tem certeza que deseja excluir o funil <strong>{deletingPipeline?.name}</strong> e
              todas as etapas vinculadas? Esta ação não pode ser desfeita.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (deletingPipeline) {
                  deletePipeline.mutate(deletingPipeline.id);
                  setDeletingPipeline(null);
                }
              }}
            >
              Sim, Excluir Funil
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function PipelineStagesManager({
  pipeline,
}: {
  pipeline: { id: string; name: string; department_ids?: string[] | null };
}) {
  const qc = useQueryClient();
  const { activeCompanyId } = useActiveCompany();
  const { selectedUnitId } = useUnit();
  const { profile } = useAuth();
  const [newStageName, setNewStageName] = useState("");
  const [newStageColor, setNewStageColor] = useState("#3b82f6"); // Default blue
  const [managingChecklistStage, setManagingChecklistStage] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [managingSlaStage, setManagingSlaStage] = useState<{
    id: string;
    name: string;
    color?: string;
    sla_enabled?: boolean | null;
    sla_minutes?: number | null;
    sla_warning_pct?: number | null;
  } | null>(null);
  const [apiDialogOpen, setApiDialogOpen] = useState(false);
  const [apiStageId, setApiStageId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editingStageId, setEditingStageId] = useState<string | null>(null);
  const [editingStageName, setEditingStageName] = useState("");

  const copyText = (text: string, label: string, key?: string) => {
    navigator.clipboard.writeText(text);
    toast.success(`${label} copiado!`);
    if (key) {
      setCopiedId(key);
      setTimeout(() => setCopiedId((curr) => (curr === key ? null : curr)), 1800);
    }
  };

  // We need a fallback unit_id if selectedUnitId is null, because the original table requires it.
  const { data: fallbackUnit } = useQuery({
    queryKey: ["first-unit", activeCompanyId],
    enabled: !selectedUnitId && !!activeCompanyId,
    queryFn: async () => {
      const { data } = await supabase
        .from("units")
        .select("id")
        .eq("company_id", activeCompanyId!)
        .limit(1)
        .single();
      return data;
    },
  });

  const effectiveUnitId = selectedUnitId || fallbackUnit?.id;

  // Departamentos da empresa para controle de acesso ao funil
  const { data: companyDepartments } = useQuery({
    queryKey: ["departments", activeCompanyId],
    enabled: !!activeCompanyId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("departments")
        .select("id, name")
        .eq("company_id", activeCompanyId!)
        .order("name");
      if (error) throw error;
      return data || [];
    },
  });

  const updatePipelineDepartments = useMutation({
    mutationFn: async (nextDeptIds: string[]) => {
      const { error } = await (supabase.from("pipelines") as any)
        .update({ department_ids: nextDeptIds })
        .eq("id", pipeline.id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Permissão de departamentos do funil atualizada!");
      qc.invalidateQueries({ queryKey: ["pipelines"] });
    },
    onError: (e) =>
      toast.error("Erro ao atualizar departamentos do funil", {
        description: (e as Error).message,
      }),
  });

  const activeDeptIds: string[] = Array.isArray(pipeline.department_ids)
    ? pipeline.department_ids
    : [];

  const togglePipelineDepartment = (deptId: string) => {
    const next = activeDeptIds.includes(deptId)
      ? activeDeptIds.filter((id) => id !== deptId)
      : [...activeDeptIds, deptId];
    updatePipelineDepartments.mutate(next);
  };

  const { data: stages, isLoading } = useQuery({
    queryKey: ["pipeline-stages", pipeline.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("pipeline_stages")
        .select("*")
        .eq("pipeline_id", pipeline.id)
        .order("order", { ascending: true });
      if (error) throw error;
      return data;
    },
  });

  // Query counts of checklist items per stage
  const { data: checklistCounts } = useQuery({
    queryKey: ["stage-checklist-counts", pipeline.id],
    enabled: !!stages && stages.length > 0,
    queryFn: async () => {
      const stageIds = stages?.map((s) => s.id) || [];
      if (stageIds.length === 0) return {};
      const { data, error } = await supabase
        .from("stage_checklist_items")
        .select("stage_id, id")
        .in("stage_id", stageIds);
      if (error) {
        console.warn("Could not fetch checklist counts:", error);
        return {};
      }
      const counts: Record<string, number> = {};
      data?.forEach((item: any) => {
        counts[item.stage_id] = (counts[item.stage_id] || 0) + 1;
      });
      return counts;
    },
  });

  const createStage = useMutation({
    mutationFn: async () => {
      if (!effectiveUnitId) throw new Error("Nenhuma unidade encontrada para vincular a etapa.");
      const newOrder =
        stages && stages.length > 0 ? Math.max(...stages.map((s) => s.order)) + 1 : 1;
      const { error } = await supabase.from("pipeline_stages").insert({
        pipeline_id: pipeline.id,
        unit_id: effectiveUnitId,
        name: newStageName,
        color: newStageColor,
        order: newOrder,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Etapa criada!");
      setNewStageName("");
      qc.invalidateQueries({ queryKey: ["pipeline-stages", pipeline.id] });
    },
    onError: (e) => toast.error("Erro", { description: (e as Error).message }),
  });

  const deleteStage = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("pipeline_stages").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Etapa excluída.");
      qc.invalidateQueries({ queryKey: ["pipeline-stages", pipeline.id] });
    },
    onError: (e) => toast.error("Erro", { description: (e as Error).message }),
  });

  const updateStageColor = useMutation({
    mutationFn: async ({ id, color }: { id: string; color: string }) => {
      const { error } = await supabase.from("pipeline_stages").update({ color }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["pipeline-stages", pipeline.id] }),
  });

  const updateStageName = useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) => {
      const trimmed = name.trim();
      if (!trimmed) throw new Error("O nome da etapa não pode ficar vazio.");
      const { error } = await supabase
        .from("pipeline_stages")
        .update({ name: trimmed })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Nome da etapa atualizado!");
      setEditingStageId(null);
      setEditingStageName("");
      qc.invalidateQueries({ queryKey: ["pipeline-stages"] });
    },
    onError: (e) => toast.error("Erro ao renomear etapa", { description: (e as Error).message }),
  });

  const updateStageMetaEvent = useMutation({
    mutationFn: async ({ id, metaEvent }: { id: string; metaEvent: string }) => {
      const val = metaEvent === "none" ? null : metaEvent;
      try {
        const { error } = await (supabase.from("pipeline_stages") as any)
          .update({ meta_event_name: val })
          .eq("id", id);
        if (error && error.code !== "42703") throw error;
      } catch (e: any) {
        if (e?.code !== "42703") throw e;
      }
    },
    onSuccess: () => {
      toast.success("Evento Meta CAPI da etapa atualizado!");
      qc.invalidateQueries({ queryKey: ["pipeline-stages", pipeline.id] });
    },
    onError: (e) => toast.error("Erro ao atualizar evento", { description: (e as Error).message }),
  });

  const reorderStages = useMutation({
    mutationFn: async (orderedStageIds: string[]) => {
      const updates = orderedStageIds.map((id, index) =>
        supabase
          .from("pipeline_stages")
          .update({ order: index + 1 })
          .eq("id", id),
      );
      await Promise.all(updates);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pipeline-stages", pipeline.id] });
      qc.invalidateQueries({ queryKey: ["pipeline-stages-by-pipeline", pipeline.id] });
    },
    onError: (e) => toast.error("Erro ao reordenar etapas", { description: (e as Error).message }),
  });

  const onDragEnd = (result: any) => {
    if (!result.destination || !stages) return;
    const items = Array.from(stages);
    const [reorderedItem] = items.splice(result.source.index, 1);
    items.splice(result.destination.index, 0, reorderedItem);

    // Optimistic update
    qc.setQueryData(["pipeline-stages", pipeline.id], items);

    const orderedIds = items.map((s) => s.id);
    reorderStages.mutate(orderedIds);
  };

  return (
    <Card>
      <CardHeader className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2">
            <Settings2 className="h-5 w-5" />
            Etapas: {pipeline.name}
          </CardTitle>
          <CardDescription>
            Gerencie as colunas do seu quadro Kanban. Arraste as etapas para reordenar.
          </CardDescription>
          <div className="flex items-center gap-1.5 pt-0.5">
            <span className="text-[11px] text-muted-foreground">ID do Funil:</span>
            <button
              type="button"
              onClick={() => copyText(pipeline.id, "ID do funil", `pipeline-${pipeline.id}`)}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-muted/70 hover:bg-muted border text-[11px] font-mono text-foreground transition-colors cursor-pointer"
              title="Clique para copiar o pipeline_id"
            >
              <span>{pipeline.id}</span>
              {copiedId === `pipeline-${pipeline.id}` ? (
                <Check className="h-3 w-3 text-emerald-500" />
              ) : (
                <Copy className="h-3 w-3 text-muted-foreground" />
              )}
            </button>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5 shrink-0 cursor-pointer"
          onClick={() => {
            setApiStageId(stages?.[0]?.id || null);
            setApiDialogOpen(true);
          }}
        >
          <Code2 className="h-4 w-4 text-primary" />
          <span>Integração API</span>
        </Button>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Departamentos com acesso a este funil */}
        <div className="rounded-lg border bg-muted/20 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
              <Building2 className="h-4 w-4 text-primary" />
              <span>Departamentos com acesso a este funil</span>
            </div>
            <span className="text-[11px] text-muted-foreground">
              {activeDeptIds.length === 0
                ? "Visível para todos os departamentos"
                : `Restrito a ${activeDeptIds.length} departamento(s) + Admins`}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={activeDeptIds.length === 0 ? "default" : "outline"}
              className="h-7 text-xs px-2.5 cursor-pointer"
              disabled={updatePipelineDepartments.isPending}
              onClick={() => updatePipelineDepartments.mutate([])}
            >
              Todos os departamentos
            </Button>
            {companyDepartments?.map((dept) => {
              const selected = activeDeptIds.includes(dept.id);
              return (
                <Button
                  key={dept.id}
                  type="button"
                  size="sm"
                  variant={selected ? "default" : "outline"}
                  className="h-7 text-xs px-2.5 gap-1.5 cursor-pointer"
                  disabled={updatePipelineDepartments.isPending}
                  onClick={() => togglePipelineDepartment(dept.id)}
                >
                  {selected && <Check className="h-3 w-3" />}
                  {dept.name}
                </Button>
              );
            })}
          </div>
        </div>

        <div className="flex items-end gap-3">
          <div className="flex-1 space-y-1">
            <label className="text-sm font-medium">Nome da Etapa</label>
            <Input
              placeholder="Ex: Prospecção, Negociação..."
              value={newStageName}
              onChange={(e) => setNewStageName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && newStageName) createStage.mutate();
              }}
            />
          </div>
          <div className="space-y-1">
            <label className="text-sm font-medium">Cor</label>
            <div className="flex h-9 w-14 overflow-hidden rounded-md border border-input">
              <input
                type="color"
                value={newStageColor}
                onChange={(e) => setNewStageColor(e.target.value)}
                className="h-full w-full cursor-pointer bg-transparent border-0 p-0"
              />
            </div>
          </div>
          <Button
            onClick={() => createStage.mutate()}
            disabled={!newStageName || createStage.isPending || !effectiveUnitId}
          >
            <Plus className="mr-2 h-4 w-4" /> Adicionar
          </Button>
        </div>

        {!effectiveUnitId && !fallbackUnit && (
          <p className="text-sm text-destructive">
            Por favor, crie uma unidade primeiro para poder adicionar etapas.
          </p>
        )}

        <div className="space-y-2">
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Carregando etapas...</p>
          ) : stages?.length === 0 ? (
            <p className="text-sm text-muted-foreground border-dashed border-2 rounded-md p-6 text-center">
              Nenhuma etapa configurada neste funil.
            </p>
          ) : (
            <DragDropContext onDragEnd={onDragEnd}>
              <Droppable droppableId="pipeline-stages-droppable">
                {(provided) => (
                  <div ref={provided.innerRef} {...provided.droppableProps} className="space-y-2">
                    {stages?.map((stage, index) => (
                      <Draggable key={stage.id} draggableId={stage.id} index={index}>
                        {(provided, snapshot) => (
                          <div
                            ref={provided.innerRef}
                            {...provided.draggableProps}
                            className={`flex items-center gap-3 p-3 bg-muted/30 border rounded-md transition-all ${
                              snapshot.isDragging
                                ? "shadow-lg bg-card ring-2 ring-primary/40 z-10"
                                : ""
                            }`}
                          >
                            <div
                              {...provided.dragHandleProps}
                              className="cursor-grab active:cursor-grabbing p-1 -m-1 text-muted-foreground hover:text-foreground"
                              title="Arraste para reordenar"
                            >
                              <GripVertical className="h-4 w-4" />
                            </div>

                            <span className="text-xs font-mono text-muted-foreground w-4">
                              {index + 1}
                            </span>

                            <div className="relative flex h-8 w-8 overflow-hidden rounded-md border border-input shrink-0">
                              <input
                                type="color"
                                value={stage.color}
                                onChange={(e) =>
                                  updateStageColor.mutate({ id: stage.id, color: e.target.value })
                                }
                                className="h-full w-full cursor-pointer bg-transparent border-0 p-0"
                                title="Alterar cor"
                              />
                            </div>

                            <div className="flex-1 min-w-0">
                              {editingStageId === stage.id ? (
                                <div className="flex items-center gap-1.5">
                                  <Input
                                    value={editingStageName}
                                    onChange={(e) => setEditingStageName(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter" && editingStageName.trim()) {
                                        updateStageName.mutate({
                                          id: stage.id,
                                          name: editingStageName,
                                        });
                                      } else if (e.key === "Escape") {
                                        setEditingStageId(null);
                                        setEditingStageName("");
                                      }
                                    }}
                                    className="h-7 text-sm max-w-[240px]"
                                    autoFocus
                                  />
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-500/10 shrink-0"
                                    disabled={!editingStageName.trim() || updateStageName.isPending}
                                    onClick={() =>
                                      updateStageName.mutate({
                                        id: stage.id,
                                        name: editingStageName,
                                      })
                                    }
                                    title="Salvar nome"
                                  >
                                    <Check className="h-3.5 w-3.5" />
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-muted-foreground hover:text-foreground shrink-0"
                                    onClick={() => {
                                      setEditingStageId(null);
                                      setEditingStageName("");
                                    }}
                                    title="Cancelar"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </Button>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5 group/name">
                                  <div
                                    className="font-medium text-sm truncate cursor-pointer"
                                    onDoubleClick={() => {
                                      setEditingStageId(stage.id);
                                      setEditingStageName(stage.name);
                                    }}
                                    title="Clique duplo ou no lápis para editar o nome"
                                  >
                                    {stage.name}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingStageId(stage.id);
                                      setEditingStageName(stage.name);
                                    }}
                                    className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer shrink-0"
                                    title="Editar nome da etapa"
                                  >
                                    <Edit2 className="h-3 w-3" />
                                  </button>
                                </div>
                              )}
                              <div className="flex items-center gap-1.5 mt-0.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    copyText(stage.id, `ID da etapa "${stage.name}"`, `stage-${stage.id}`)
                                  }
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-background/80 hover:bg-background border text-[10px] font-mono text-muted-foreground hover:text-foreground transition-colors cursor-pointer max-w-full"
                                  title="Clique para copiar o stage_id"
                                >
                                  <span className="truncate">ID: {stage.id}</span>
                                  {copiedId === `stage-${stage.id}` ? (
                                    <Check className="h-2.5 w-2.5 text-emerald-500 shrink-0" />
                                  ) : (
                                    <Copy className="h-2.5 w-2.5 shrink-0" />
                                  )}
                                </button>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="text-[11px] text-muted-foreground hidden sm:inline">
                                Meta CAPI:
                              </span>
                              <Select
                                value={(stage as any).meta_event_name || "none"}
                                onValueChange={(val) =>
                                  updateStageMetaEvent.mutate({ id: stage.id, metaEvent: val })
                                }
                              >
                                <SelectTrigger className="h-8 w-[140px] text-xs">
                                  <SelectValue placeholder="Sem evento" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="none">Nenhum (Sem envio)</SelectItem>
                                  <SelectItem value="Lead">Lead</SelectItem>
                                  <SelectItem value="Contact">Contact</SelectItem>
                                  <SelectItem value="Schedule">Schedule (Agendamento)</SelectItem>
                                  <SelectItem value="SubmitApplication">
                                    Submit Application
                                  </SelectItem>
                                  <SelectItem value="QualifiedLead">Qualified Lead</SelectItem>
                                  <SelectItem value="InitiateCheckout">
                                    Initiate Checkout
                                  </SelectItem>
                                  <SelectItem value="Purchase">Purchase (Compra)</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>

                            <Button
                              type="button"
                              variant={stage.sla_enabled ? "secondary" : "outline"}
                              size="sm"
                              className={`h-8 gap-1.5 text-xs font-medium cursor-pointer shrink-0 ${
                                stage.sla_enabled
                                  ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/20"
                                  : "border-border/80 hover:border-primary/40 text-muted-foreground hover:text-foreground"
                              }`}
                              onClick={() => setManagingSlaStage(stage)}
                              title="Configurar SLA / Tempo limite desta etapa"
                            >
                              <Clock className="h-3.5 w-3.5" />
                              <span>SLA</span>
                              {stage.sla_enabled && stage.sla_minutes ? (
                                <Badge
                                  variant="outline"
                                  className="px-1.5 py-0 text-[10px] h-4 bg-background/80 font-bold border-amber-500/40 text-amber-700 dark:text-amber-300"
                                >
                                  {formatSlaDuration(stage.sla_minutes)}
                                </Badge>
                              ) : null}
                            </Button>

                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 gap-1.5 text-xs font-medium border-border/80 hover:border-primary/40 hover:text-primary transition-colors cursor-pointer shrink-0"
                              onClick={() => setManagingChecklistStage(stage)}
                              title="Configurar critérios / passos de qualificação desta etapa"
                            >
                              <CheckSquare className="h-3.5 w-3.5 text-primary" />
                              <span>Passos</span>
                              {checklistCounts && (checklistCounts[stage.id] ?? 0) > 0 && (
                                <Badge
                                  variant="secondary"
                                  className="px-1.5 py-0 text-[10px] h-4 bg-primary/10 text-primary font-bold"
                                >
                                  {checklistCounts[stage.id]}
                                </Badge>
                              )}
                            </Button>

                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => {
                                if (
                                  confirm(
                                    "Excluir esta etapa? Todas as oportunidades nela podem ficar sem etapa definida.",
                                  )
                                ) {
                                  deleteStage.mutate(stage.id);
                                }
                              }}
                            >
                              <Trash2 className="h-4 w-4 text-destructive" />
                            </Button>
                          </div>
                        )}
                      </Draggable>
                    ))}
                    {provided.placeholder}
                  </div>
                )}
              </Droppable>
            </DragDropContext>
          )}
        </div>
      </CardContent>

      <StageChecklistDialog
        stage={managingChecklistStage}
        open={!!managingChecklistStage}
        onOpenChange={(open) => !open && setManagingChecklistStage(null)}
      />

      <StageSlaDialog
        stage={managingSlaStage}
        open={!!managingSlaStage}
        onOpenChange={(open) => !open && setManagingSlaStage(null)}
      />

      <Dialog open={apiDialogOpen} onOpenChange={setApiDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Code2 className="h-5 w-5 text-primary" />
              Integração API — Criar Cards no CRM
            </DialogTitle>
            <DialogDescription>
              Use os IDs abaixo para criar cards diretamente neste funil e etapa a partir de outro
              sistema (ERP, n8n, Make, Webhook, etc.).
            </DialogDescription>
          </DialogHeader>

          {(() => {
            const origin =
              typeof window !== "undefined" ? window.location.origin : "https://seu-dominio";
            const endpointUrl = `${origin}/api/crm/cards`;
            const activeStage =
              stages?.find((s) => s.id === apiStageId) || stages?.[0] || null;
            const samplePayload = {
              pipeline_id: pipeline.id,
              ...(activeStage ? { stage_id: activeStage.id } : {}),
              title: "Novo Lead - Maria Silva",
              value: 500,
              notes: "Enviado via integração externa",
              avoid_duplicate: true,
              contact: {
                name: "Maria Silva",
                phone: "27999990000",
                email: "maria@exemplo.com",
                source: "Integração Externa",
                tags: ["api"],
              },
            };
            const payloadJson = JSON.stringify(samplePayload, null, 2);
            const curlSnippet = `curl -X POST "${endpointUrl}" \\\n  -H "Authorization: Bearer SUA_CHAVE_API" \\\n  -H "Content-Type: application/json" \\\n  -d '${payloadJson}'`;

            return (
              <div className="space-y-4 text-sm">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">
                      Funil (pipeline_id)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <Input value={pipeline.id} readOnly className="h-8 font-mono text-xs" />
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="h-8 w-8 shrink-0"
                        onClick={() => copyText(pipeline.id, "pipeline_id", "modal-pipe")}
                      >
                        {copiedId === "modal-pipe" ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">
                      Etapa de destino (stage_id)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <Select
                        value={activeStage?.id || ""}
                        onValueChange={(val) => setApiStageId(val)}
                      >
                        <SelectTrigger className="h-8 text-xs">
                          <SelectValue placeholder="Selecione uma etapa" />
                        </SelectTrigger>
                        <SelectContent>
                          {stages?.map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {activeStage && (
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="h-8 w-8 shrink-0"
                          onClick={() => copyText(activeStage.id, "stage_id", "modal-stage")}
                          title="Copiar stage_id"
                        >
                          {copiedId === "modal-stage" ? (
                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </Button>
                      )}
                    </div>
                    {activeStage && (
                      <p className="text-[11px] font-mono text-muted-foreground truncate">
                        {activeStage.id}
                      </p>
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">
                    Endpoint (POST)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <Input value={endpointUrl} readOnly className="h-8 font-mono text-xs" />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 gap-1 shrink-0 text-xs"
                      onClick={() => copyText(endpointUrl, "URL do endpoint", "modal-url")}
                    >
                      {copiedId === "modal-url" ? (
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      Copiar
                    </Button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-muted-foreground">
                      Corpo JSON (pronto para usar)
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1 text-xs"
                      onClick={() => copyText(payloadJson, "JSON", "modal-json")}
                    >
                      {copiedId === "modal-json" ? (
                        <Check className="h-3 w-3 text-emerald-500" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      Copiar JSON
                    </Button>
                  </div>
                  <pre className="p-3 rounded-md bg-muted/60 border text-xs font-mono overflow-x-auto leading-relaxed">
                    {payloadJson}
                  </pre>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-muted-foreground">
                      Exemplo cURL
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1 text-xs"
                      onClick={() => copyText(curlSnippet, "Comando cURL", "modal-curl")}
                    >
                      {copiedId === "modal-curl" ? (
                        <Check className="h-3 w-3 text-emerald-500" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      Copiar cURL
                    </Button>
                  </div>
                  <pre className="p-3 rounded-md bg-muted/60 border text-[11px] font-mono overflow-x-auto leading-relaxed">
                    {curlSnippet}
                  </pre>
                </div>

                <div className="rounded-md bg-primary/5 border border-primary/20 p-3 text-xs text-muted-foreground space-y-1">
                  <p className="font-medium text-foreground">Autenticação</p>
                  <p>
                    Gere sua chave em <strong>Configurações → API / MCP</strong> e envie no header{" "}
                    <code className="px-1 py-0.5 rounded bg-muted font-mono">
                      Authorization: Bearer atendi_mcp_live_...
                    </code>{" "}
                    ou{" "}
                    <code className="px-1 py-0.5 rounded bg-muted font-mono">x-api-key</code>. Para
                    listar todos os funis e etapas via API, use{" "}
                    <code className="px-1 py-0.5 rounded bg-muted font-mono">
                      GET /api/crm/pipelines
                    </code>
                    .
                  </p>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
