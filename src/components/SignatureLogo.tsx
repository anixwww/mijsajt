interface SignatureLogoProps {
  className?: string;
}

export function SignatureLogo({ className = '' }: SignatureLogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="10 14 1088 360"
      fill="none"
      role="img"
      aria-label="Андрій Даньків"
      className={`block w-[260px] sm:w-[330px] md:w-[384px] h-auto select-none text-pine-night dark:text-cream transition-colors duration-200 ${className}`}
    >
      <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" fill="none">
        {/* А */}
        <path
          strokeWidth={9}
          d="M24 216 C50 182, 80 110, 113 28 C100 84, 102 142, 121 215"
        />
        <path strokeWidth={7.8} d="M56 154 C84 148, 112 144, 141 146" />

        {/* н */}
        <path strokeWidth={8.2} d="M161 183 C165 193, 169 202, 173 211" />
        <path strokeWidth={7.6} d="M170 200 C184 198, 198 194, 210 190" />
        <path strokeWidth={8.4} d="M207 183 C213 192, 220 202, 226 213" />

        {/* д */}
        <path
          strokeWidth={8}
          d="M266 187 C257 184, 248 191, 249 199 C250 206, 261 206, 267 196"
        />
        <path
          strokeWidth={8.6}
          d="M267 196 C265 212, 282 234, 303 272 C311 267, 318 262, 323 259"
        />
        <path
          strokeWidth={8.6}
          d="M303 272 C314 300, 322 329, 316 348 C311 362, 297 363, 287 351 C274 335, 274 313, 286 295 C293 285, 300 280, 305 278"
        />

        {/* р */}
        <path strokeWidth={8.6} d="M348 205 C355 225, 376 274, 394 322" />
        <path
          strokeWidth={8}
          d="M348 207 C352 198, 366 198, 372 206 C377 214, 369 223, 355 222"
        />

        {/* і */}
        <path strokeWidth={8.2} d="M405 189 C408 198, 411 206, 414 214" />

        {/* й */}
        <path
          strokeWidth={8.2}
          d="M437 193 C440 206, 445 213, 452 213 C458 213, 463 205, 466 194 C468 205, 472 213, 478 213 C484 213, 489 207, 493 200"
        />
        <path strokeWidth={7.6} d="M453 156 C460 167, 473 166, 482 151" />

        {/* Д */}
        <path
          strokeWidth={9}
          d="M589 196 C611 163, 628 118, 637 72 C652 126, 672 178, 697 212"
        />
        <path
          strokeWidth={8}
          d="M535 228 C558 220, 588 217, 628 216 C658 216, 682 214, 697 212"
        />

        {/* а */}
        <path
          strokeWidth={8}
          d="M738 195 C727 189, 712 196, 711 205 C710 214, 722 217, 734 210 C739 206, 740 199, 738 195"
        />
        <path
          strokeWidth={8.2}
          d="M741 193 C741 203, 743 213, 749 217 C756 221, 766 222, 776 222"
        />

        {/* н */}
        <path strokeWidth={8.2} d="M788 190 C792 198, 795 206, 798 214" />
        <path strokeWidth={7.6} d="M796 204 C806 203, 816 201, 824 199" />
        <path strokeWidth={8.2} d="M820 190 C825 199, 830 208, 835 216" />

        {/* ь */}
        <path strokeWidth={8.2} d="M852 191 C855 199, 858 207, 862 215" />
        <path
          strokeWidth={7.8}
          d="M862 215 C868 203, 884 200, 893 207 C899 212, 892 218, 874 219"
        />

        {/* к */}
        <path strokeWidth={8.2} d="M916 189 C920 199, 924 208, 927 216" />
        <path
          strokeWidth={7.8}
          d="M945 193 C938 199, 932 204, 926 206 C938 210, 950 217, 968 215"
        />

        {/* і */}
        <path strokeWidth={8.2} d="M989 192 C992 200, 995 208, 998 215" />

        {/* в */}
        <path
          strokeWidth={7.8}
          d="M1037 177 C1025 150, 1019 117, 1029 94 C1039 70, 1061 59, 1074 72 C1085 84, 1083 111, 1067 136 C1056 153, 1045 168, 1037 177"
        />
        <path
          strokeWidth={8.8}
          d="M1037 177 C1046 200, 1059 231, 1062 249 C1064 262, 1053 269, 1036 274"
        />
      </g>
      <g fill="currentColor">
        <circle cx="400" cy="161" r="5.2" />
        <circle cx="984" cy="166" r="5.2" />
      </g>
    </svg>
  );
}
