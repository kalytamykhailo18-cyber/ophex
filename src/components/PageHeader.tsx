import BackButton from "@/components/BackButton";

export default function PageHeader({
  title,
  subtitle,
  backHref,
  backLabel = "Voltar",
  Icon,
  iconColor,
  children,
}: {
  title: string;
  subtitle?: string;
  // Quando informado, mostra um botão de retorno claro acima do título. Ele volta
  // para a página ANTERIOR de fato (histórico), usando backHref só como fallback
  // quando não há histórico nesta aba. Use em páginas abertas a partir de outra
  // (detalhe de um registro, item do hub de Administração) sem entrada no menu.
  backHref?: string;
  backLabel?: string;
  // Ícone de identidade da página, na cor do item correspondente do menu.
  Icon?: (p: { className?: string }) => React.ReactNode;
  iconColor?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="mb-6">
      {backHref ? (
        <BackButton
          fallbackHref={backHref}
          label={backLabel}
          className="mb-2 inline-flex items-center gap-1.5 text-sm font-medium text-muted transition-colors hover:text-brand"
        />
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-start gap-3">
          {Icon ? (
            <span
              className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
              style={iconColor ? { backgroundColor: `${iconColor}1a`, color: iconColor } : undefined}
            >
              <Icon className="h-5 w-5" />
            </span>
          ) : null}
          <div>
            <h1 className="page-title">{title}</h1>
            {subtitle ? <p className="page-sub">{subtitle}</p> : null}
          </div>
        </div>
        {children ? <div className="flex flex-wrap items-center justify-end gap-2">{children}</div> : null}
      </div>
    </div>
  );
}
