import { Component, input } from '@angular/core';

@Component({
  selector: 'lib-cacic-miniature',
  templateUrl: './cacic-miniature.component.html',
  styleUrls: ['./cacic-miniature.component.scss'],
  imports: [],
})
export class CacicMiniatureComponent {
  width = input<string>('100%');
  height = input<string>('100%');
}
