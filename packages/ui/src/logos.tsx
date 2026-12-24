import type { SVGProps } from 'react';

export type McpClientId =
  | 'grok-bot'
  | 'grok'
  | 'claude'
  | 'claude-code'
  | 'cursor'
  | 'antigravity'
  | 'codex'
  | 'vscode'
  | 'windsurf';

export type ChannelConnectorId = 'whatsapp';

export type ConnectorId = McpClientId | ChannelConnectorId;

export interface BrandLogoProps extends Omit<SVGProps<SVGSVGElement>, 'width' | 'height'> {
  readonly id: ConnectorId;
  readonly size?: number;
  readonly title?: string;
}

export function BrandLogo({ id, size = 20, title, className, ...rest }: BrandLogoProps) {
  const accessibilityProps = title
    ? { role: 'img' as const, 'aria-label': title }
    : { 'aria-hidden': true as const };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      {...accessibilityProps}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      {renderLogoPaths(id)}
    </svg>
  );
}

function renderLogoPaths(id: ConnectorId) {
  switch (id) {
    case 'grok-bot':
      return (
        <>
          <circle cx="11.5" cy="12.5" r="7.25" stroke="currentColor" strokeWidth="1.75" />
          <path
            d="M5.5 18.5L18.5 5.5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="19" cy="18.5" r="2.25" fill="currentColor" />
        </>
      );

    case 'grok':
      return (
        <>
          <circle cx="12" cy="12" r="7.75" stroke="currentColor" strokeWidth="1.75" />
          <path
            d="M5.25 18.75L18.75 5.25"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
          <path
            d="M8.5 8.5L11.25 11.25"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </>
      );

    case 'claude':
      return (
        <g stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M12 3.25V20.75" />
          <path d="M3.25 12H20.75" />
          <path d="M5.8 5.8L18.2 18.2" />
          <path d="M18.2 5.8L5.8 18.2" />
          <circle cx="12" cy="12" r="2.1" fill="currentColor" stroke="none" />
        </g>
      );

    case 'claude-code':
      return (
        <>
          <rect
            x="3"
            y="4"
            width="18"
            height="16"
            rx="2.5"
            stroke="currentColor"
            strokeWidth="1.75"
          />
          <path
            d="M7 9.25L10 12L7 14.75"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M15.25 9.25V14.75"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <path d="M12.5 12H18" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </>
      );

    case 'cursor':
      return (
        <>
          <path
            d="M12 2.75L20 7.35V16.65L12 21.25L4 16.65V7.35L12 2.75Z"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d="M12 2.75V12M12 12L20 7.35M12 12L4 7.35M12 12L17.25 15.1"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path d="M12 12L20 7.35V16.65L12 21.25V12Z" fill="currentColor" fillOpacity="0.18" />
        </>
      );

    case 'antigravity':
      return (
        <>
          <path
            d="M12 3.5L19.25 18.5H15.6L12 10.9L8.4 18.5H4.75L12 3.5Z"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path
            d="M5.25 15.25C7.6 13.4 10.1 12.6 12 12.6C13.9 12.6 16.4 13.4 18.75 15.25"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx="12" cy="17.75" r="1.4" fill="currentColor" />
        </>
      );

    case 'codex':
      return (
        <>
          <path
            d="M12 3L19.5 7.33V16.67L12 21L4.5 16.67V7.33L12 3Z"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path
            d="M10.25 9.25L7.5 12L10.25 14.75"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M13.75 9.25L16.5 12L13.75 14.75"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );

    case 'vscode':
      return (
        <>
          <path
            d="M16.5 3.25L20.5 5.2V18.8L16.5 20.75L7.25 12L16.5 3.25Z"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d="M3.5 8.2L7.25 12L3.5 15.8L5.6 17.2L16.5 7.4V16.6L5.6 6.8L3.5 8.2Z"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinejoin="round"
          />
        </>
      );

    case 'windsurf':
      return (
        <g stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 17.5C6.8 11.5 10.4 7.5 15.75 5.25C14.2 9.4 13.75 13 13.75 17.5" />
          <path d="M9.5 18.5C11.9 13.9 15 10.8 20 8.9C18.8 12.4 18.5 15.2 18.5 18.5" />
        </g>
      );

    case 'whatsapp':
      return (
        <>
          <path
            d="M12 3.5C7.3 3.5 3.5 7.2 3.5 11.8C3.5 13.4 4 15 4.85 16.3L3.75 20.25L7.85 19.2C9.1 19.85 10.5 20.2 12 20.2C16.7 20.2 20.5 16.45 20.5 11.85C20.5 7.25 16.7 3.5 12 3.5Z"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d="M9.1 8.85C8.9 8.85 8.6 9.05 8.45 9.35C8.2 9.85 8.3 10.95 9.4 12.25C10.5 13.55 11.8 14.55 13.2 14.95C13.95 15.15 14.6 14.95 15.05 14.45C15.25 14.2 15.25 13.85 15 13.65L13.75 12.95C13.55 12.85 13.3 12.9 13.15 13.05L12.65 13.55C11.9 13.2 11 12.35 10.55 11.55L11.05 11.05C11.2 10.9 11.25 10.65 11.15 10.45L10.45 9.2C10.3 8.95 9.95 8.85 9.1 8.85Z"
            fill="currentColor"
          />
        </>
      );
  }
}
