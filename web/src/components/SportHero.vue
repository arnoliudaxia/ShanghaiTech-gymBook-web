<script setup>
import tableTennisHero from '../assets/hero-table-tennis.webp'
import volleyballHero from '../assets/hero-volleyball.webp'

defineProps({ sport: { type: String, required: true } })

const rasters = {
  'table-tennis': tableTennisHero,
  volleyball: volleyballHero,
}
</script>

<template>
  <div class="hero-art" :data-sport="sport" aria-hidden="true">
    <div v-if="sport === 'badminton'" class="smash"></div>
    <img v-else-if="rasters[sport]" class="hero-photo" :src="rasters[sport]" alt="" />
    <svg v-else viewBox="0 0 845 368" preserveAspectRatio="xMaxYMax meet">
      <defs>
        <pattern id="strings" width="7" height="7" patternUnits="userSpaceOnUse">
          <path d="M0 0H7M0 0V7" fill="none" stroke="black" stroke-width="1.4"/>
        </pattern>
        <!-- Profile, jersey and planted legs share the same cut-paper highlights. -->
        <g id="profile">
          <path d="M-28 43-23 23Q-39 8-37-12L-45-8-39-24-46-22-32-34-36-39-16-40-21-47 3-42 0-49 19-40 17-45Q41-34 38-15L31-20 30-6 38 7 31 9 31 17 26 19 26 26Q24 32 7 30L4 46Z"/>
          <path fill="white" d="M-18 7Q-28-14-15-7L-10 0-4-19 6-13 3-23 22-16 19-23 30-17 28-10 17-10 30-5 36 6 28 7 29 12 17 14 26 17 23 23 4 18-10 6 1 22-15 13Z"/>
        </g>
        <g id="jersey">
          <path d="M-26 26Q-55 27-74 55L-91 98-48 116-40 104-42 145-55 165-44 168-59 191Q0 217 65 190L54 174 65 171 51 150 66 91 84 100 108 56Q74 23 29 29L7 25Z"/>
          <path fill="white" d="M-33 29Q-13 62 16 36L5 38-22 29ZM30 35Q73 39 96 64L84 60 72 75Q69 51 30 35ZM-81 88Q-70 48-41 42L-67 67-56 65ZM-45 75Q-16 108 46 83L22 97 43 96Q-5 117-25 103L-13 136ZM-36 133L-23 159 25 148-39 175-30 162ZM48 121L34 159 53 169 42 149Z"/>
        </g>
        <g id="stance">
          <path d="M-55 181Q-78 186-119 203L-193 223Q-214 225-221 246L-282 343-314 368H-235L-182 287-148 273-74 268-24 243 29 258 91 285 102 357 96 368H158L144 266Q142 250 124 236L56 179Z"/>
          <path fill="white" d="M-66 191L-167 231-97 220-130 234-45 205ZM-183 242L-163 264-195 275-254 340-205 253ZM-12 221L72 269 45 239 99 250 36 209 55 234ZM100 271L126 258 141 344 125 313 125 334Z"/>
        </g>
        <g id="hand">
          <path d="M-24-7-10-17 9-14 18-6 13 11-2 16-18 10Z"/>
          <path fill="white" d="M-16-7-9-13 7-9 11-3-5-6 1 4Z"/>
        </g>
      </defs>
      <path fill="var(--action)" d="M0 368 87 271 845 127V368Z"/>
      <path d="M45 318 845 157M205 368 845 231M408 210 506 368M753 146 845 202" stroke="white" stroke-width="3" fill="none"/>
      <g v-if="sport === 'table-tennis'">
        <!-- Low forehand drive -->
        <use href="#stance" transform="translate(345 69) scale(1.15 1)"/>
        <path d="M340 138 250 157 173 127 144 105 128 104 146 119 114 113 101 120 128 124 113 131 134 133 164 143Q236 196 262 194L335 184Z"/>
        <path fill="white" d="M298 155 243 166 183 140 240 177Z"/>
        <g transform="translate(449 93) rotate(30)"><use href="#jersey"/><use href="#profile" transform="rotate(-13)"/></g>
        <path d="M458 170 508 151 540 190 607 140 625 157Q576 235 540 235 509 229 458 170Z"/>
        <path fill="white" d="M479 183 510 168 537 204 604 149 565 191 574 190 535 214 516 190Z"/>
        <g transform="translate(618 147) rotate(45)">
          <path d="M-6 27V-25C-6-41-45-39-45-85A45 49 0 1 1 45-85C45-39 6-41 6-25V27Z"/>
          <path fill="white" d="M-38-93Q-28-139 16-123Q-17-126-38-93ZM-18-46H18L11-40H-11Z"/>
          <use href="#hand"/>
        </g>
        <circle cx="762" cy="84" r="13"/>
        <path d="M513 310 845 275V368H372Z"/><path d="M393 363 845 310M608 348 782 284" stroke="white" stroke-width="4"/>
      </g>
      <g v-else-if="sport === 'tennis'">
        <!-- Open-stance forehand, racket rising through contact -->
        <use href="#stance" transform="translate(327 49) scale(1.1 1.1)"/>
        <path d="M283 108 189 149 111 115 98 92 88 89 92 105 63 84 58 89 74 108 51 103 55 112 97 129Q179 202 202 189L290 161Z"/>
        <path fill="white" d="M267 124 188 162 128 131 186 175Z"/>
        <g transform="translate(340 58) rotate(5)"><use href="#jersey"/><use href="#profile"/></g>
        <path d="M390 132 418 100 493 155 588 138 594 160Q522 199 478 195L427 167Z"/>
        <path fill="white" d="M413 130 485 175 567 146 483 164 425 117Z"/>
        <g transform="translate(592 147) rotate(65)">
          <path d="M-7 36V-47L-30-94H-20L0-59 20-94H30L7-47V36Z"/>
          <ellipse cy="-150" rx="51" ry="72" fill="url(#strings)" stroke="black" stroke-width="9"/>
          <use href="#hand"/>
        </g>
        <circle cx="778" cy="179" r="20"/><path d="M761 169Q783 174 775 198M779 160Q777 177 797 180" fill="none" stroke="white" stroke-width="3"/>
      </g>
      <g v-else-if="sport === 'pickleball'">
        <!-- Forward lunge and short volley -->
        <use href="#stance" transform="translate(295 105) scale(1 0.89)"/>
        <path d="M333 140 242 131 142 73 134 50 126 47 127 65 96 39 106 61 84 55 93 71 133 89Q212 163 230 167L307 187Z"/>
        <path fill="white" d="M165 94 239 141 291 142 241 152Z"/>
        <g transform="translate(414 98) rotate(39)"><use href="#jersey"/><use href="#profile" transform="rotate(-28)"/></g>
        <path d="M409 208 451 172 506 223 602 223 610 247Q526 272 491 265Z"/>
        <path fill="white" d="M428 201 496 247 561 230 501 235 454 189Z"/>
        <g transform="translate(611 233) rotate(53)">
          <path d="M-9 32V-39L-48-77Q-56-85-56-101V-168Q-56-190-34-190H34Q56-190 56-168V-101Q56-85 48-77L9-39V32Z"/>
          <path fill="white" d="M-48-98V-166Q-48-182-32-182H23L-27-177Q-42-177-42-160ZM-21-59H21L16-53H-16Z"/>
          <use href="#hand"/>
        </g>
        <circle cx="779" cy="81" r="24"/><g fill="white"><circle cx="779" cy="81" r="4"/><circle v-for="a in 6" :key="a" :transform="`rotate(${60*a} 779 81)`" cx="779" cy="66" r="3.6"/></g>
      </g>
      <g v-else-if="sport === 'volleyball'">
        <!-- Airborne spike -->
        <path d="M353 275 283 326 205 302 184 277 144 254Q125 250 137 274L182 327 282 377 373 348 420 368H500L450 280Z"/>
        <path fill="white" d="M169 290 207 312 284 335 332 305 308 334 278 349 211 322ZM378 310 453 354 430 322Z"/>
        <path d="M327 176 247 205 140 192 117 177 106 178 116 190 77 186 91 198 76 201 98 208 141 211 249 246 338 221Z"/>
        <path fill="white" d="M175 201 250 218 308 193 245 228Z"/>
        <g transform="translate(372 100) rotate(-9) scale(1.1)"><use href="#jersey"/><use href="#profile" transform="rotate(-27)"/></g>
        <path d="M432 145 473 106 547 24 567 27 598 9 605 11 591 21 627 14 634 17 606 28 636 28 629 34 608 37 628 42 619 47 584 43 565 51 531 114 470 186Z"/>
        <path fill="white" d="M457 142 549 34 553 44 516 87 518 96 474 151Z"/>
        <g transform="translate(687 66) rotate(18)">
          <circle r="51"/><path d="M0 0Q-13-28 5-50M-20 12Q-37-18-21-44M0 0Q34-1 41 29M-1-23Q34-24 49 3M0 0Q-11 28-44 24M21 10Q10 44-20 45" stroke="white" stroke-width="5" fill="none"/>
        </g>
      </g>
      <g v-else-if="sport === 'swimming'">
        <!-- Freestyle recovery and bow wave -->
        <path d="M18 329 154 244 322 180 275 141 169 181 128 214 93 218 70 229 99 199 147 157 274 69Q294 56 315 78L425 171 492 202 627 189 757 218 802 247 740 242 629 235 510 276 272 341Z"/>
        <path fill="white" d="M149 172 288 87 355 142 292 111 305 134 283 123ZM213 235Q370 122 410 209L373 193 399 217Q341 179 213 235ZM520 233 624 202 742 228 619 215Z"/>
        <g transform="translate(475 172) rotate(29) scale(1.45)"><circle cy="-7" r="42"/><use href="#profile"/><path fill="white" d="M-42-19Q-8-73 32-27L3-40Z"/><path d="M-32-11H34V0H10L3-8H-32Z"/></g>
        <path fill="white" d="M0 301 259 249 211 282 460 227 403 268 717 239 540 277 567 256 287 329 333 296 70 354Z"/>
        <path d="M62 361 364 301 307 339 662 267 411 343 445 318 229 368 281 333Z"/>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.hero-art { position: absolute; right: 0; bottom: 0; width: 55%; height: 100%; pointer-events: none; }
.hero-art svg { width: 100%; height: 100%; display: block; }
.hero-photo {
  position: absolute;
  right: 0;
  bottom: 0;
  width: 100%;
  height: auto;
  display: block;
}
.smash {
  position: absolute;
  bottom: 0;
  right: 0;
  width: 100%;
  aspect-ratio: 845 / 368;
  background: url('../assets/court-hero.webp') right bottom / 181.82% auto no-repeat;
}
.smash::before {
  content: '';
  position: absolute;
  left: 15.74%;
  width: 30.3%;
  height: 20.7%;
  background: url('../assets/court-top.webp') center top / 100% 104% no-repeat;
  mix-blend-mode: multiply;
}
@media (max-width: 800px) {
  .hero-art { position: relative; width: min(100%, 500px); height: auto; aspect-ratio: 845 / 368; margin-left: auto; }
  .hero-art svg { position: absolute; bottom: 0; }
}
</style>
