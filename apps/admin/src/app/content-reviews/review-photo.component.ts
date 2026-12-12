import { Component, input, linkedSignal } from '@angular/core';

@Component({
  selector: 'app-review-photo',
  template: `
    @if (photoUrl(); as url) {
      <img
        [src]="url"
        [alt]="alt()"
        width="112"
        height="112"
        loading="lazy"
        referrerpolicy="no-referrer"
        (error)="photoUrl.set(null)" />
    } @else {
      {{ value() === 'Oculta' || value() === 'Visível quando disponível' ? value() : 'Foto indisponível' }}
    }
  `,
  styles: `
    img {
      display: block;
      max-width: 100%;
      height: auto;
      border-radius: 0.5rem;
    }
  `,
})
export class ReviewPhotoComponent {
  readonly value = input.required<string>();
  readonly alt = input.required<string>();
  readonly photoUrl = linkedSignal(() => {
    const value = this.value();
    return value.startsWith('https://lh3.googleusercontent.com/') ? value : null;
  });
}
