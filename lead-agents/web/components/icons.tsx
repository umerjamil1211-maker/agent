      import type { SVGProps } from 'react';

      type IconProps = SVGProps<SVGSVGElement> & { size?: number };

      function base({ size = 16, ...props }: IconProps) {
        return {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round' as const,
          strokeLinejoin: 'round' as const,
          'aria-hidden': true,
          ...props,
        };
}

        export const IconPlay = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="M7 5.5v13l11-6.5-11-6.5Z" fill="currentColor" stroke="none" />
          </svg>
        );
        export const IconPause = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="M8 5v14M16 5v14" />
          </svg>
        );
        export const IconStop = (p: IconProps) => (
          <svg {...base(p)}>
            <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
          </svg>
        );
        export const IconCheck = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="m5 12.5 4.5 4.5L19 7.5" />
          </svg>
        );
        export const IconSheet = (p: IconProps) => (
          <svg {...base(p)}>
            <rect x="4" y="3.5" width="16" height="17" rx="2" />
            <path d="M4 9h16M4 14.5h16M10 9v11.5" />
          </svg>
        );
        export const IconX = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        );
        export const IconAlert = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="M12 8v5M12 16.5v.5" />
            <path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z" />
          </svg>
        );
        export const IconExternal = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
          </svg>
        );
        export const IconChevron = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="m9 6 6 6-6 6" />
          </svg>
        );
        export const IconChevronDown = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="m6 9 6 6 6-6" />
          </svg>
        );
        export const IconRefresh = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="M20 11a8 8 0 0 0-14.8-3.9M4 5v4h4M4 13a8 8 0 0 0 14.8 3.9M20 19v-4h-4" />
          </svg>
        );
        export const IconSearch = (p: IconProps) => (
          <svg {...base(p)}>
            <circle cx="11" cy="11" r="6.5" />
            <path d="m20 20-4.2-4.2" />
          </svg>
        );
        export const IconMail = (p: IconProps) => (
          <svg {...base(p)}>
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="m3.5 6.5 8.5 6 8.5-6" />
          </svg>
        );
        export const IconPhone = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="M5 4h3.5l1.5 4.5-2 1.5a11 11 0 0 0 6 6l1.5-2L20 15.5V19a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1Z" />
          </svg>
        );
        export const IconPencil = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" />
          </svg>
        );
        export const IconSend = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="M20.5 3.5 10 14M20.5 3.5 14 20.5l-4-6.5-6.5-4 17-6.5Z" />
          </svg>
        );
        export const IconShield = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="M12 3 5 6v5c0 4.5 3 8.2 7 10 4-1.8 7-5.5 7-10V6l-7-3Z" />
          </svg>
        );
        export const IconDoc = (p: IconProps) => (
          <svg {...base(p)}>
            <path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
            <path d="M14 3v5h5M9 13h6M9 17h6" />
          </svg>
        );

        /** LinkedIn mark, drawn as a filled glyph so it reads at 12-14px. */
        export const IconLinkedIn = ({ size = 16, ...props }: IconProps) => (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
            <path d="M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28ZM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13ZM7.12 20.45H3.56V9h3.56v11.45ZM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0Z" />
          </svg>
        );

        export const IconInstagram = ({ size = 16, ...props }: IconProps) => (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
            <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" />
            <circle cx="12" cy="12" r="4.2" />
            <circle cx="17.6" cy="6.4" r="0.6" fill="currentColor" stroke="none" />
          </svg>
        );

        export const IconXLogo = ({ size = 16, ...props }: IconProps) => (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
            <path d="M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.66l-5.21-6.82-5.97 6.82H1.68l7.73-8.84L1.25 2.25h6.83l4.71 6.23 5.45-6.23Zm-1.16 17.52h1.83L7.08 4.13H5.12l11.96 15.64Z" />
          </svg>
        );

        export const IconTikTok = ({ size = 16, ...props }: IconProps) => (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
            <path d="M16.6 5.82A4.28 4.28 0 0 1 15.54 3h-3.09v12.4a2.59 2.59 0 0 1-2.59 2.5 2.6 2.6 0 0 1-2.6-2.6 2.6 2.6 0 0 1 3.35-2.49V9.66a5.68 5.68 0 0 0-.75-.05 5.69 5.69 0 0 0-5.69 5.69A5.69 5.69 0 0 0 9.86 21a5.69 5.69 0 0 0 5.69-5.69V9.01a7.33 7.33 0 0 0 4.29 1.38V7.3a4.3 4.3 0 0 1-3.24-1.48Z" />
          </svg>
        );

        export const IconReddit = ({ size = 16, ...props }: IconProps) => (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
            <path d="M24 11.78a2.62 2.62 0 0 0-4.45-1.87 12.9 12.9 0 0 0-6.92-2.17l1.17-5.53 3.84.82a1.87 1.87 0 1 0 .19-.91l-4.29-.91a.47.47 0 0 0-.55.36l-1.31 6.17a12.94 12.94 0 0 0-7.03 2.17 2.62 2.62 0 1 0-2.89 4.28 5.1 5.1 0 0 0-.06.79c0 4.03 4.69 7.3 10.48 7.3s10.48-3.27 10.48-7.3a5.1 5.1 0 0 0-.06-.78A2.62 2.62 0 0 0 24 11.78ZM6 13.65a1.87 1.87 0 1 1 1.87 1.87A1.87 1.87 0 0 1 6 13.65Zm10.45 4.95c-1.28 1.28-3.73 1.38-4.45 1.38s-3.17-.1-4.45-1.38a.49.49 0 0 1 .69-.69c.81.81 2.53 1.09 3.76 1.09s2.95-.28 3.76-1.09a.49.49 0 1 1 .69.69Zm-.33-3.08A1.87 1.87 0 1 1 18 13.65a1.87 1.87 0 0 1-1.88 1.87Z" />
          </svg>
        );

        export const IconFacebook = ({ size = 16, ...props }: IconProps) => (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
            <path d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.23 2.68.23v2.97h-1.51c-1.49 0-1.96.93-1.96 1.88v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.1 24 18.1 24 12.07Z" />
          </svg>
);
