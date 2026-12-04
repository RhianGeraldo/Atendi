/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useActiveCompany } from "@/lib/active-company-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  BookOpen,
  CalendarClock,
  Edit,
  Link2,
  Loader2,
  Plus,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

interface UsefulLink {
  label: string;
  url: string;
  when_to_use?: string;
}

interface CompanyAiSkillRow {
  id: string;
  company_id: string;
  slug: string;
  title: string;
  category: string;
  trigger_description: string;
  content: string;
  always_inject_summary: boolean;
  starts_at: string | null;
  ends_at: string | null;
  is_active: boolean;
  order_index: number;
}

const CATEGORY_LABELS: Record<string, string> = {
  campaign: "Campanha",
  policy: "Política",
  script: "Script",
  faq: "FAQ",
  objection: "Objeção",
};

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function toDateInputValue(iso: string | null): string {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

function formatDateBR(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

function getSkillStatusBadge(skill: CompanyAiSkillRow) {
  if (!skill.is_active) {
    return <Badge variant="secondary">Inativa</Badge>;
  }
  const now = Date.now();
  if (skill.starts_at && new Date(skill.starts_at).getTime() > now) {
    return <Badge variant="outline">Agendada</Badge>;
  }
  if (skill.ends_at && new Date(skill.ends_at).getTime() < now) {
    return <Badge variant="destructive">Expirada</Badge>;
  }
  return <Badge className="bg-emerald-600 hover:bg-emerald-600 text-white">Vigente</Badge>;
}

export function AiKnowledgeTab() {
  const { activeCompanyId } = useActiveCompany();
  const qc = useQueryClient();

  // Form da Base Única da Empresa
  const [brandSummary, setBrandSummary] = useState("");
  const [toneOfVoice, setToneOfVoice] = useState("");
  const [servicesOffered, setServicesOffered] = useState("");
  const [servicesNotOffered, setServicesNotOffered] = useState("");
  const [paymentRules, setPaymentRules] = useState("");
  const [ethicsAndForbidden, setEthicsAndForbidden] = useState("");
  const [globalRules, setGlobalRules] = useState("");
  const [usefulLinks, setUsefulLinks] = useState<UsefulLink[]>([]);

  // Modal de Skill / Campanha
  const [isSkillModalOpen, setIsSkillModalOpen] = useState(false);
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null);
  const [skillTitle, setSkillTitle] = useState("");
  const [skillSlug, setSkillSlug] = useState("");
  const [skillCategory, setSkillCategory] = useState("campaign");
  const [skillTrigger, setSkillTrigger] = useState("");
  const [skillContent, setSkillContent] = useState("");
  const [skillAlwaysInject, setSkillAlwaysInject] = useState(true);
  const [skillStartsAt, setSkillStartsAt] = useState("");
  const [skillEndsAt, setSkillEndsAt] = useState("");
  const [skillActive, setSkillActive] = useState(true);

  const { data: knowledge, isLoading: loadingKnowledge } = useQuery({
    queryKey: ["company_ai_knowledge", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return null;
      const { data, error } = await supabase
        .from("company_ai_knowledge" as any)
        .select("*")
        .eq("company_id", activeCompanyId)
        .maybeSingle();
      if (error) throw error;
      return data as any;
    },
    enabled: !!activeCompanyId,
  });

  const { data: skills = [], isLoading: loadingSkills } = useQuery({
    queryKey: ["company_ai_skills", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return [];
      const { data, error } = await supabase
        .from("company_ai_skills" as any)
        .select("*")
        .eq("company_id", activeCompanyId)
        .order("order_index", { ascending: true })
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data as unknown as CompanyAiSkillRow[]) || [];
    },
    enabled: !!activeCompanyId,
  });

  useEffect(() => {
    if (!knowledge) {
      setBrandSummary("");
      setToneOfVoice("");
      setServicesOffered("");
      setServicesNotOffered("");
      setPaymentRules("");
      setEthicsAndForbidden("");
      setGlobalRules("");
      setUsefulLinks([]);
      return;
    }
    setBrandSummary(knowledge.brand_summary || "");
    setToneOfVoice(knowledge.tone_of_voice || "");
    setServicesOffered(knowledge.services_offered || "");
    setServicesNotOffered(knowledge.services_not_offered || "");
    setPaymentRules(knowledge.payment_rules || "");
    setEthicsAndForbidden(knowledge.ethics_and_forbidden || "");
    setGlobalRules(knowledge.global_rules || "");
    setUsefulLinks(Array.isArray(knowledge.useful_links) ? knowledge.useful_links : []);
  }, [knowledge]);

  const saveKnowledge = useMutation({
    mutationFn: async () => {
      if (!activeCompanyId) throw new Error("Empresa ativa não selecionada");
      const cleanLinks = usefulLinks.filter((l) => l.label.trim() && l.url.trim());
      const { error } = await supabase.from("company_ai_knowledge" as any).upsert(
        {
          company_id: activeCompanyId,
          brand_summary: brandSummary.trim() || null,
          tone_of_voice: toneOfVoice.trim() || null,
          services_offered: servicesOffered.trim() || null,
          services_not_offered: servicesNotOffered.trim() || null,
          payment_rules: paymentRules.trim() || null,
          ethics_and_forbidden: ethicsAndForbidden.trim() || null,
          global_rules: globalRules.trim() || null,
          useful_links: cleanLinks,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "company_id" },
      );
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Base Única da Empresa salva! Todas as IAs já passam a usar estas regras.");
      qc.invalidateQueries({ queryKey: ["company_ai_knowledge", activeCompanyId] });
    },
    onError: (e) =>
      toast.error("Erro ao salvar Base da Empresa", { description: (e as Error).message }),
  });

  const resetSkillForm = () => {
    setEditingSkillId(null);
    setSkillTitle("");
    setSkillSlug("");
    setSkillCategory("campaign");
    setSkillTrigger("");
    setSkillContent("");
    setSkillAlwaysInject(true);
    setSkillStartsAt("");
    setSkillEndsAt("");
    setSkillActive(true);
  };

  const openEditSkill = (skill: CompanyAiSkillRow) => {
    setEditingSkillId(skill.id);
    setSkillTitle(skill.title);
    setSkillSlug(skill.slug);
    setSkillCategory(skill.category || "policy");
    setSkillTrigger(skill.trigger_description || "");
    setSkillContent(skill.content || "");
    setSkillAlwaysInject(!!skill.always_inject_summary);
    setSkillStartsAt(toDateInputValue(skill.starts_at));
    setSkillEndsAt(toDateInputValue(skill.ends_at));
    setSkillActive(skill.is_active);
    setIsSkillModalOpen(true);
  };

  const saveSkill = useMutation({
    mutationFn: async () => {
      if (!activeCompanyId) throw new Error("Empresa ativa não selecionada");
      if (!skillTitle.trim() || !skillTrigger.trim() || !skillContent.trim()) {
        throw new Error("Título, Gatilho (quando usar) e Conteúdo são obrigatórios.");
      }
      const finalSlug = slugify(skillSlug || skillTitle);
      if (!finalSlug) throw new Error("Não foi possível gerar um identificador (slug) válido.");

      const payload = {
        company_id: activeCompanyId,
        title: skillTitle.trim(),
        slug: finalSlug,
        category: skillCategory,
        trigger_description: skillTrigger.trim(),
        content: skillContent.trim(),
        always_inject_summary: skillAlwaysInject,
        starts_at: skillStartsAt ? new Date(`${skillStartsAt}T00:00:00-03:00`).toISOString() : null,
        ends_at: skillEndsAt ? new Date(`${skillEndsAt}T23:59:59-03:00`).toISOString() : null,
        is_active: skillActive,
        updated_at: new Date().toISOString(),
      };

      if (editingSkillId) {
        const { error } = await supabase
          .from("company_ai_skills" as any)
          .update(payload)
          .eq("id", editingSkillId);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("company_ai_skills" as any).insert([payload]);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success(editingSkillId ? "Módulo atualizado!" : "Módulo criado na Base da Empresa!");
      setIsSkillModalOpen(false);
      resetSkillForm();
      qc.invalidateQueries({ queryKey: ["company_ai_skills", activeCompanyId] });
    },
    onError: (e) => toast.error("Erro ao salvar módulo", { description: (e as Error).message }),
  });

  const toggleSkillActive = useMutation({
    mutationFn: async ({ id, is_active }: { id: string; is_active: boolean }) => {
      const { error } = await supabase
        .from("company_ai_skills" as any)
        .update({ is_active, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["company_ai_skills", activeCompanyId] });
    },
    onError: (e) => toast.error("Erro ao atualizar status", { description: (e as Error).message }),
  });

  const deleteSkill = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from("company_ai_skills" as any)
        .delete()
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Módulo excluído.");
      qc.invalidateQueries({ queryKey: ["company_ai_skills", activeCompanyId] });
    },
    onError: (e) => toast.error("Erro ao excluir módulo", { description: (e as Error).message }),
  });

  if (loadingKnowledge) {
    return (
      <div className="flex items-center justify-center py-12 text-muted-foreground gap-2">
        <Loader2 className="h-4 w-4 animate-spin" />
        Carregando Base Única da Empresa...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-medium flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-primary" />
            Base Única da Empresa (Cérebro Compartilhado)
          </h3>
          <p className="text-sm text-muted-foreground">
            Preencha uma única vez as regras, políticas e campanhas da empresa. Todas as IAs
            consultam automaticamente esta base, sem precisar repetir texto em cada agente.
          </p>
        </div>
        <Button onClick={() => saveKnowledge.mutate()} disabled={saveKnowledge.isPending}>
          {saveKnowledge.isPending ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <Save className="h-4 w-4 mr-2" />
          )}
          Salvar Base da Empresa
        </Button>
      </div>

      {/* Card 1: Identidade e Portfólio */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-primary" />
            Identidade & Portfólio
          </CardTitle>
          <CardDescription>
            O que a empresa faz, o que NÃO faz e como se comunica com os clientes.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <label className="text-sm font-medium">Sobre a Empresa & Diferenciais</label>
            <Textarea
              placeholder="Ex: Somos a Rede Estética & Laser, referência em epilação a laser com tecnologia Ultra Fiber Diodo..."
              value={brandSummary}
              onChange={(e) => setBrandSummary(e.target.value)}
              className="min-h-[90px]"
            />
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">Tom de Voz Oficial da Marca</label>
            <Textarea
              placeholder="Ex: Acolhedor, humano, direto e elegante. Mensagens curtas de 1 a 2 frases, sempre com 1 pergunta por vez."
              value={toneOfVoice}
              onChange={(e) => setToneOfVoice(e.target.value)}
              className="min-h-[90px]"
            />
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">Serviços que ATENDEMOS</label>
            <Textarea
              placeholder="Ex: Depilação/epilação a laser, clareamento íntimo e de manchas, peeling a laser, rejuvenescimento, remoção de tatuagem e micropigmentação."
              value={servicesOffered}
              onChange={(e) => setServicesOffered(e.target.value)}
              className="min-h-[90px]"
            />
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">O que NÃO atendemos (e como contornar)</label>
            <Textarea
              placeholder="Ex: Não fazemos vasos, varizes, injetáveis nem plano de saúde. Diga com clareza que não fazemos e faça a ponte para epilação a laser."
              value={servicesNotOffered}
              onChange={(e) => setServicesNotOffered(e.target.value)}
              className="min-h-[90px]"
            />
          </div>
        </CardContent>
      </Card>

      {/* Card 2: Pagamento, Ética e Regras Gerais */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" />
            Pagamento, Ética & Regras Gerais
          </CardTitle>
          <CardDescription>
            Fonte única para evitar contradições entre agentes (cada agente pode habilitar ou
            ocultar a parte de pagamento).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">Política Oficial de Pagamento</label>
              <Textarea
                placeholder="Ex: Apresentar primeiro cartão de crédito, débito ou Pix. Recorrente apenas se o cliente pedir (máximo 10x; 12x recorrente proibido)."
                value={paymentRules}
                onChange={(e) => setPaymentRules(e.target.value)}
                className="min-h-[95px]"
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Ética & Termos Proibidos</label>
              <Textarea
                placeholder='Ex: Nunca dizer "definitivo", "para sempre", "100% seguro" ou garantir resultado. Falar em redução de 80% a 90% dos pelos.'
                value={ethicsAndForbidden}
                onChange={(e) => setEthicsAndForbidden(e.target.value)}
                className="min-h-[95px]"
              />
            </div>
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">Regras Gerais (válidas para todas as IAs)</label>
            <Textarea
              placeholder="Ex: Nunca perguntar 'Como posso ajudar?' se o cliente veio de anúncio. Sempre perguntar a unidade se ainda não souber."
              value={globalRules}
              onChange={(e) => setGlobalRules(e.target.value)}
              className="min-h-[80px]"
            />
          </div>
        </CardContent>
      </Card>

      {/* Card 3: Links Oficiais */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Link2 className="h-4 w-4 text-primary" />
              Links Oficiais
            </CardTitle>
            <CardDescription>
              Links compartilhados como Portal do Cliente, página de agendamento ou catálogo.
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setUsefulLinks((prev) => [...prev, { label: "", url: "", when_to_use: "" }])
            }
          >
            <Plus className="h-4 w-4 mr-1" />
            Adicionar Link
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {usefulLinks.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Nenhum link cadastrado ainda. Clique em "Adicionar Link" para incluir o Portal do
              Cliente ou outros links úteis.
            </p>
          ) : (
            usefulLinks.map((link, idx) => (
              <div
                key={idx}
                className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center border rounded-md p-2.5 bg-muted/10"
              >
                <Input
                  className="md:col-span-3"
                  placeholder="Nome (ex: Portal do Cliente)"
                  value={link.label}
                  onChange={(e) =>
                    setUsefulLinks((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, label: e.target.value } : item,
                      ),
                    )
                  }
                />
                <Input
                  className="md:col-span-4"
                  placeholder="https://..."
                  value={link.url}
                  onChange={(e) =>
                    setUsefulLinks((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, url: e.target.value } : item)),
                    )
                  }
                />
                <Input
                  className="md:col-span-4"
                  placeholder="Quando usar (ex: agendar ou remarcar)"
                  value={link.when_to_use || ""}
                  onChange={(e) =>
                    setUsefulLinks((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, when_to_use: e.target.value } : item,
                      ),
                    )
                  }
                />
                <div className="md:col-span-1 flex justify-end">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => setUsefulLinks((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* Card 4: Campanhas Vigentes & Skills sob Demanda */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-primary" />
              Campanhas Vigentes & Skills sob Demanda
            </CardTitle>
            <CardDescription>
              Campanhas com data de expiração automática e módulos detalhados que a IA consulta só
              quando o assunto surge na conversa (Progressive Disclosure).
            </CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              resetSkillForm();
              setIsSkillModalOpen(true);
            }}
          >
            <Plus className="h-4 w-4 mr-1" />
            Nova Campanha / Skill
          </Button>
        </CardHeader>
        <CardContent>
          {loadingSkills ? (
            <div className="text-sm text-muted-foreground py-4">Carregando módulos...</div>
          ) : skills.length === 0 ? (
            <div className="border border-dashed rounded-lg p-6 text-center text-sm text-muted-foreground">
              Nenhuma campanha ou skill cadastrada ainda. Crie sua primeira campanha (ex: Micro Day
              ou Pós Black) com data de vigência automática.
            </div>
          ) : (
            <div className="space-y-2.5">
              {skills.map((skill) => (
                <div
                  key={skill.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border rounded-lg p-3.5 hover:bg-muted/20 transition-colors"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-sm">{skill.title}</span>
                      <Badge variant="outline" className="text-[11px]">
                        {CATEGORY_LABELS[skill.category] || skill.category}
                      </Badge>
                      {getSkillStatusBadge(skill)}
                      <code className="text-[11px] bg-muted px-1.5 py-0.5 rounded text-muted-foreground">
                        {skill.slug}
                      </code>
                    </div>
                    <p className="text-xs text-muted-foreground line-clamp-2">
                      <span className="font-medium text-foreground">Quando usar:</span>{" "}
                      {skill.trigger_description}
                    </p>
                    {(skill.starts_at || skill.ends_at) && (
                      <p className="text-[11px] text-muted-foreground">
                        Vigência:{" "}
                        {skill.starts_at ? formatDateBR(skill.starts_at) : "Início imediato"} até{" "}
                        {skill.ends_at ? formatDateBR(skill.ends_at) : "Sem data fim"}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Switch
                      checked={skill.is_active}
                      onCheckedChange={(checked) =>
                        toggleSkillActive.mutate({ id: skill.id, is_active: checked })
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => openEditSkill(skill)}
                    >
                      <Edit className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => {
                        if (confirm(`Excluir o módulo "${skill.title}"?`)) {
                          deleteSkill.mutate(skill.id);
                        }
                      }}
                    >
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modal Criar / Editar Campanha ou Skill */}
      <Dialog
        open={isSkillModalOpen}
        onOpenChange={(open) => {
          if (!open) resetSkillForm();
          setIsSkillModalOpen(open);
        }}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingSkillId ? "Editar Campanha / Skill" : "Nova Campanha ou Skill"}
            </DialogTitle>
            <DialogDescription>
              A IA vê apenas o título e o gatilho no início da conversa e carrega o conteúdo
              completo sob demanda quando o cliente tocar no assunto.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Título *</label>
                <Input
                  placeholder="Ex: Campanha Micro Day (R$ 99,90)"
                  value={skillTitle}
                  onChange={(e) => {
                    setSkillTitle(e.target.value);
                    if (!editingSkillId) setSkillSlug(slugify(e.target.value));
                  }}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Categoria</label>
                <Select value={skillCategory} onValueChange={setSkillCategory}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="campaign">Campanha (com vigência)</SelectItem>
                    <SelectItem value="policy">Política / Regra</SelectItem>
                    <SelectItem value="script">Script de Atendimento</SelectItem>
                    <SelectItem value="faq">FAQ / Dúvida Frequente</SelectItem>
                    <SelectItem value="objection">Contorno de Objeção</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Identificador (slug)</label>
                <Input
                  placeholder="micro-day"
                  value={skillSlug}
                  onChange={(e) => setSkillSlug(slugify(e.target.value))}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Início (opcional)</label>
                <Input
                  type="date"
                  value={skillStartsAt}
                  onChange={(e) => setSkillStartsAt(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Fim / Expiração (opcional)</label>
                <Input
                  type="date"
                  value={skillEndsAt}
                  onChange={(e) => setSkillEndsAt(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Gatilho — Quando a IA deve usar isso? *</label>
              <Input
                placeholder="Ex: Use quando o cliente mencionar Micro Day, remoção de micropigmentação ou sobrancelha."
                value={skillTrigger}
                onChange={(e) => setSkillTrigger(e.target.value)}
              />
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Conteúdo / Regras Detalhadas *</label>
              <Textarea
                placeholder="Escreva aqui as regras completas que a IA deve seguir quando este assunto surgir..."
                value={skillContent}
                onChange={(e) => setSkillContent(e.target.value)}
                className="min-h-[140px]"
              />
            </div>

            <div className="flex items-center justify-between border rounded-md p-3 bg-muted/10">
              <div>
                <p className="text-sm font-medium">Injetar resumo no início da conversa</p>
                <p className="text-xs text-muted-foreground">
                  Recomendado para campanhas ativas que a IA precisa reconhecer na 1ª mensagem.
                </p>
              </div>
              <Switch checked={skillAlwaysInject} onCheckedChange={setSkillAlwaysInject} />
            </div>

            <div className="flex items-center justify-between border rounded-md p-3 bg-muted/10">
              <div>
                <p className="text-sm font-medium">Módulo ativo</p>
                <p className="text-xs text-muted-foreground">Desative para pausar sem apagar.</p>
              </div>
              <Switch checked={skillActive} onCheckedChange={setSkillActive} />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setIsSkillModalOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={() => saveSkill.mutate()} disabled={saveSkill.isPending}>
              {saveSkill.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {editingSkillId ? "Salvar Alterações" : "Criar Módulo"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
