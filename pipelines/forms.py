import re

from django import forms
from .models import Pipeline, PipelinePoint, PipelineIssue, MaintenanceTask, MapStyleConfig, MainLine, Borehole, Point, PointGPS


class PipelineByMainLineSelect(forms.Select):
    """Select widget that adds data-main-line to pipeline options for client-side filtering."""

    def __init__(self, *args, **kwargs):
        self.pipeline_main_line_map = kwargs.pop('pipeline_main_line_map', {})
        super().__init__(*args, **kwargs)

    def create_option(self, name, value, label, selected, index, subindex=None, attrs=None):
        option = super().create_option(name, value, label, selected, index, subindex=subindex, attrs=attrs)
        if value:
            try:
                pipeline_id = int(getattr(value, 'value', value))
            except (TypeError, ValueError):
                pipeline_id = None
            main_line_id = self.pipeline_main_line_map.get(pipeline_id)
            if main_line_id:
                option['attrs']['data-main-line'] = str(main_line_id)
        return option


class MainLineForm(forms.ModelForm):
    class Meta:
        model = MainLine
        fields = ['name', 'description']
        widgets = {
            'description': forms.Textarea(attrs={'rows': 3}),
        }


class BoreholeForm(forms.ModelForm):
    class Meta:
        model = Borehole
        fields = ['name', 'description']
        widgets = {
            'description': forms.Textarea(attrs={'rows': 3}),
        }


class BoreholeGPSPointForm(forms.Form):
    borehole = forms.ModelChoiceField(queryset=Borehole.objects.all().order_by('name'), label='Borehole name')
    latitude = forms.DecimalField(max_digits=10, decimal_places=7)
    longitude = forms.DecimalField(max_digits=10, decimal_places=7)
    accuracy = forms.DecimalField(max_digits=8, decimal_places=2, required=False, help_text='GPS accuracy in meters')
    sequence = forms.IntegerField(min_value=1, initial=1)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields['borehole'].queryset = Borehole.objects.all().order_by('name')


class PointForm(forms.ModelForm):
    class Meta:
        model = Point
        fields = ['main_line', 'name', 'description']
        widgets = {
            'description': forms.Textarea(attrs={'rows': 3}),
        }


class PointGPSForm(forms.ModelForm):
    class Meta:
        model = PointGPS
        fields = ['point', 'latitude', 'longitude', 'accuracy', 'sequence']

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields['point'].queryset = Point.objects.all().order_by('name')


class PipelineForm(forms.ModelForm):
    class Meta:
        model = Pipeline
        fields = ['name', 'description', 'main_line', 'xaafad', 'length', 'register_date', 'status']
        widgets = {'register_date': forms.DateInput(attrs={'type': 'date'})}


class PipelineImportForm(forms.Form):
    pipeline_file = forms.FileField(help_text='Upload CSV file with pipeline list.')
    update_existing = forms.BooleanField(
        required=False,
        initial=True,
        help_text='Update existing pipelines with the same name instead of creating duplicates.'
    )


class PipelinePointForm(forms.ModelForm):
    class Meta:
        model = PipelinePoint
        fields = ['pipeline', 'point_name', 'latitude', 'longitude', 'accuracy', 'sequence']


class GPSImportForm(forms.Form):
    IMPORT_MODE_CHOICES = [
        ('replace', 'Replace existing line'),
        ('append', 'Append to existing line'),
        ('new', 'Create new line'),
    ]

    gps_file = forms.FileField(
        widget=forms.ClearableFileInput(attrs={
            'accept': '.gpx,application/gpx+xml,text/xml,application/xml',
        }),
        help_text='Upload one .gpx file only. The system reads the line name from the GPX filename/name.'
    )
    import_mode = forms.ChoiceField(
        choices=IMPORT_MODE_CHOICES,
        initial='replace',
        help_text='Replace is recommended. It updates an existing line instead of creating duplicate lines.'
    )
    default_accuracy = forms.DecimalField(
        max_digits=8,
        decimal_places=2,
        required=False,
        initial=5,
        help_text='Used when the GPX file has no accuracy/HDOP value.'
    )

    def clean_gps_file(self):
        uploaded_file = self.cleaned_data['gps_file']
        if not uploaded_file.name.lower().endswith('.gpx'):
            raise forms.ValidationError('Please upload one GPX file only. CSV files are not accepted here.')
        return uploaded_file


def _subline_choice_label(pipeline):
    """User-facing label for subline dropdowns.

    The database field is named pipeline, but Maintenance and Issue forms
    should show the selected item as a subline under a main line. If names are
    stored as M1/L1, display only L1 because the main line is already selected
    in the field above.
    """
    name = (getattr(pipeline, 'name', '') or '').strip()
    main_name = (getattr(getattr(pipeline, 'main_line', None), 'name', '') or '').strip()
    prefix = f'{main_name}/' if main_name else ''
    if prefix and name.startswith(prefix):
        return name[len(prefix):] or name
    return name


class PipelineIssueForm(forms.ModelForm):
    main_line = forms.ModelChoiceField(
        queryset=MainLine.objects.all().order_by('name'),
        required=False,
        label='Main line',
        help_text='Choose a main line first, then choose the related subline.'
    )

    class Meta:
        model = PipelineIssue
        fields = ['main_line', 'pipeline', 'issue_type', 'latitude', 'longitude', 'accuracy', 'description', 'photo', 'status']

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        pipelines = Pipeline.objects.select_related('main_line').order_by('main_line__name', 'name')
        # In the Maintenance and Report Issue pages, this model field is still
        # called 'pipeline' in the database, but the user-facing choice is a
        # subline under the selected main line. Exclude main-line records such
        # as M1/M2 so the dropdown shows only real sublines.
        sublines = [p for p in pipelines if p.main_line_id and (p.name or '').strip() != (p.main_line.name or '').strip()]
        self.fields['pipeline'].label = 'Subline'
        self.fields['pipeline'].label_from_instance = _subline_choice_label
        self.fields['pipeline'].queryset = Pipeline.objects.filter(id__in=[p.id for p in sublines]).select_related('main_line').order_by('main_line__name', 'name')
        pipeline_main_line_map = {p.id: p.main_line_id for p in sublines if p.main_line_id}
        # Important: when replacing a ModelChoiceField widget after the field has
        # been created, copy the field choices to the new widget.  Without this,
        # the browser receives an empty Subline dropdown, so choosing a main line
        # cannot show any related sublines.
        self.fields['pipeline'].widget = PipelineByMainLineSelect(pipeline_main_line_map=pipeline_main_line_map)
        self.fields['pipeline'].widget.choices = self.fields['pipeline'].choices
        if self.instance and self.instance.pk and self.instance.pipeline_id:
            self.fields['main_line'].initial = self.instance.pipeline.main_line_id


class MaintenanceTaskForm(forms.ModelForm):
    main_line = forms.ModelChoiceField(
        queryset=MainLine.objects.all().order_by('name'),
        required=False,
        label='Main line',
        help_text='Choose a main line first, then choose the related subline.'
    )

    class Meta:
        model = MaintenanceTask
        fields = ['main_line', 'pipeline', 'issue', 'assigned_to', 'action_taken', 'cost', 'status', 'task_date']
        widgets = {'task_date': forms.DateInput(attrs={'type': 'date'})}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        pipelines = Pipeline.objects.select_related('main_line').order_by('main_line__name', 'name')
        # In the Maintenance and Report Issue pages, this model field is still
        # called 'pipeline' in the database, but the user-facing choice is a
        # subline under the selected main line. Exclude main-line records such
        # as M1/M2 so the dropdown shows only real sublines.
        sublines = [p for p in pipelines if p.main_line_id and (p.name or '').strip() != (p.main_line.name or '').strip()]
        self.fields['pipeline'].label = 'Subline'
        self.fields['pipeline'].label_from_instance = _subline_choice_label
        self.fields['pipeline'].queryset = Pipeline.objects.filter(id__in=[p.id for p in sublines]).select_related('main_line').order_by('main_line__name', 'name')
        pipeline_main_line_map = {p.id: p.main_line_id for p in sublines if p.main_line_id}
        # Important: when replacing a ModelChoiceField widget after the field has
        # been created, copy the field choices to the new widget.  Without this,
        # the browser receives an empty Subline dropdown, so choosing a main line
        # cannot show any related sublines.
        self.fields['pipeline'].widget = PipelineByMainLineSelect(pipeline_main_line_map=pipeline_main_line_map)
        self.fields['pipeline'].widget.choices = self.fields['pipeline'].choices
        if self.instance and self.instance.pk and self.instance.pipeline_id:
            self.fields['main_line'].initial = self.instance.pipeline.main_line_id



class PipelineMapStyleForm(forms.ModelForm):
    COLOR_FIELDS = [
        'map_label_text_color', 'map_label_background_color',
        'map_line_color', 'map_gps_point_color'
    ]

    class Meta:
        model = Pipeline
        fields = [
            'map_label_font_size', 'map_label_text_color', 'map_label_background_color',
            'map_label_background_opacity', 'map_line_color', 'map_line_weight',
            'map_gps_point_color', 'map_gps_point_radius'
        ]
        widgets = {
            'map_label_font_size': forms.NumberInput(attrs={'min': 6, 'max': 24}),
            'map_label_background_opacity': forms.NumberInput(attrs={'min': 0, 'max': 1, 'step': 0.05}),
            'map_line_weight': forms.NumberInput(attrs={'min': 1, 'max': 12}),
            'map_gps_point_radius': forms.NumberInput(attrs={'min': 1, 'max': 12}),
        }
        labels = {
            'map_label_font_size': 'Label font size',
            'map_label_text_color': 'Label text color',
            'map_label_background_color': 'Label background color',
            'map_label_background_opacity': 'Label background opacity',
            'map_line_color': 'Line color',
            'map_line_weight': 'Line thickness',
            'map_gps_point_color': 'GPS point color',
            'map_gps_point_radius': 'GPS point size',
        }
        help_texts = {
            'map_label_font_size': 'Empty uses the global label font size.',
            'map_label_text_color': 'Empty uses the global label text color.',
            'map_label_background_color': 'Leave empty for no label background.',
            'map_label_background_opacity': 'Used only when a label background color is selected.',
            'map_line_color': 'Empty uses the status/global line color.',
            'map_line_weight': 'Leave empty to use defaults: Main Line = 4, Subline = 2.',
            'map_gps_point_color': 'Empty uses the global GPS point color.',
            'map_gps_point_radius': 'Empty uses the global GPS point size.',
        }

    def __init__(self, *args, **kwargs):
        map_config = kwargs.pop('map_config', None)
        super().__init__(*args, **kwargs)
        fallback_map = {
            'map_label_text_color': ('#000000' if (getattr(map_config, 'label_text_color', '#000000') or '').lower() == '#0f766e' else (getattr(map_config, 'label_text_color', '#000000') or '#000000')) if map_config else '#000000',
            'map_label_background_color': '',
            'map_line_color': getattr(map_config, 'active_line_color', '#2563eb') if map_config else '#2563eb',
            'map_gps_point_color': getattr(map_config, 'gps_point_color', '#0f766e') if map_config else '#0f766e',
        }
        for field_name in self.COLOR_FIELDS:
            self.fields[field_name].widget = forms.TextInput(attrs={'type': 'color'})
            # HTML color inputs cannot display a blank value. When a selected line has
            # no line-specific value, show the effective global/default color so the
            # user can see where the visible map color comes from.
            if not self.initial.get(field_name) and self.instance and not getattr(self.instance, field_name, ''):
                self.fields[field_name].initial = fallback_map.get(field_name, '#000000')

        # Line thickness should always show the effective value in the UI.
        # ModelForm puts model values into self.initial before fields render. When
        # the saved database value is NULL, setting only field.initial is not
        # enough because self.initial['map_line_weight'] remains None and the
        # browser receives a blank input. Set BOTH form.initial and field.initial
        # on unbound forms so selecting a line always displays the actual value
        # being used: Main line = 4, Subline = 2.
        if (not self.is_bound) and self.instance and self.instance.pk:
            saved_weight = getattr(self.instance, 'map_line_weight', None)
            if saved_weight in (None, ''):
                name = (getattr(self.instance, 'name', '') or '').strip()
                main_name = (getattr(getattr(self.instance, 'main_line', None), 'name', '') or '').strip()
                label = name.split('/')[0].split('_')[0].split('-')[0].strip()
                has_subline_token = bool(re.search(r'(?:^|[/_\-\s])L\d+(?:$|[/_\-\s])', name, re.I))
                # If the selected pipeline name contains an L-token, it is a
                # subline even when the stored name starts with its parent main
                # line (for example M1_L1_A...).  The previous logic treated the
                # first token M1 as a main line and showed thickness 4 for
                # sublines.  Only pure main-route records use the main default.
                is_main_line = (
                    not has_subline_token
                    and (
                        bool(re.match(r'^M\d+$', name, re.I))
                        or (main_name and name.lower() == main_name.lower())
                        or bool(re.match(r'^M\d+$', label, re.I))
                        or (main_name and name.lower().startswith(main_name.lower()))
                    )
                )
                effective_weight = 4 if is_main_line else 2
                self.initial['map_line_weight'] = effective_weight
                self.fields['map_line_weight'].initial = effective_weight
            else:
                self.initial['map_line_weight'] = saved_weight
                self.fields['map_line_weight'].initial = saved_weight

        if map_config:
            self.fields['map_label_font_size'].widget.attrs.setdefault('placeholder', str(map_config.label_font_size))
            self.fields['map_label_background_opacity'].widget.attrs.setdefault('placeholder', str(map_config.label_background_opacity))
            self.fields['map_gps_point_radius'].widget.attrs.setdefault('placeholder', str(map_config.gps_point_radius))


class MapStyleConfigForm(forms.ModelForm):
    COLOR_FIELDS = [
        'label_text_color', 'label_background_color', 'active_line_color',
        'maintenance_line_color', 'damaged_line_color', 'inactive_line_color',
        'gps_point_color', 'borehole_marker_color', 'point_marker_color', 'issue_color'
    ]

    class Meta:
        model = MapStyleConfig
        fields = [
            'label_font_size', 'label_text_color', 'label_background_color',
            'label_background_opacity', 'label_repeat_count', 'active_line_color', 'maintenance_line_color',
            'damaged_line_color', 'inactive_line_color', 'line_weight',
            'gps_point_color', 'gps_point_radius',
            'borehole_marker_color', 'borehole_marker_radius',
            'point_marker_color', 'point_marker_radius', 'issue_color'
        ]
        widgets = {
            'label_font_size': forms.NumberInput(attrs={'min': 6, 'max': 24}),
            'label_background_opacity': forms.NumberInput(attrs={'min': 0, 'max': 1, 'step': 0.05}),
            'label_repeat_count': forms.NumberInput(attrs={'min': 1, 'max': 20}),
            'line_weight': forms.NumberInput(attrs={'min': 1, 'max': 12}),
            'gps_point_radius': forms.NumberInput(attrs={'min': 1, 'max': 12}),
            'borehole_marker_radius': forms.NumberInput(attrs={'min': 2, 'max': 20}),
            'point_marker_radius': forms.NumberInput(attrs={'min': 2, 'max': 20}),
        }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        for field_name in self.COLOR_FIELDS:
            self.fields[field_name].widget = forms.TextInput(attrs={'type': 'color'})
        self.fields['label_font_size'].label = 'Map label font size'
        self.fields['label_text_color'].label = 'Map label text color'
        self.fields['label_background_color'].label = 'Map label background color'
        self.fields['label_background_opacity'].label = 'Map label background opacity'
        self.fields['label_repeat_count'].label = 'Line name appearance count'
        self.fields['active_line_color'].label = 'Active pipeline line color'
        self.fields['maintenance_line_color'].label = 'Maintenance pipeline line color'
        self.fields['damaged_line_color'].label = 'Damaged pipeline line color'
        self.fields['inactive_line_color'].label = 'Inactive pipeline line color'
        self.fields['line_weight'].label = 'Default main-line thickness'
        self.fields['gps_point_color'].label = 'Pipeline GPS point color'
        self.fields['gps_point_radius'].label = 'Pipeline GPS point size'
        self.fields['borehole_marker_color'].label = 'Borehole marker color'
        self.fields['borehole_marker_radius'].label = 'Borehole marker size'
        self.fields['point_marker_color'].label = 'Point marker color'
        self.fields['point_marker_radius'].label = 'Point marker size'
        self.fields['issue_color'].label = 'Issue marker color'

class PipelineLabelOffsetForm(forms.ModelForm):
    class Meta:
        model = Pipeline
        fields = ['label_offset_x', 'label_offset_y']
        labels = {
            'label_offset_x': 'Label position X',
            'label_offset_y': 'Label position Y',
        }


class PipelineLabelRepeatForm(forms.ModelForm):
    class Meta:
        model = Pipeline
        fields = ['label_repeat_count']
        widgets = {
            'label_repeat_count': forms.NumberInput(attrs={'min': 0, 'max': 20}),
        }
        labels = {
            'label_repeat_count': 'Name repeat count for selected line',
        }
        help_texts = {
            'label_repeat_count': '0 uses the global setting. 1 shows once, 3 shows three times along this selected line.',
        }


class SimpleGPSImportForm(forms.Form):
    gps_file = forms.FileField(
        widget=forms.ClearableFileInput(attrs={
            'accept': '.csv,.gpx,text/csv,application/gpx+xml,text/xml,application/xml',
        }),
        help_text='Upload CSV or GPX. CSV columns: name, latitude, longitude, accuracy, sequence, description.'
    )
    default_accuracy = forms.DecimalField(
        max_digits=8,
        decimal_places=2,
        required=False,
        initial=5,
        help_text='Used when the file has no accuracy value.'
    )

    def clean_gps_file(self):
        uploaded_file = self.cleaned_data['gps_file']
        name = uploaded_file.name.lower()
        if not (name.endswith('.csv') or name.endswith('.gpx')):
            raise forms.ValidationError('Please upload a CSV or GPX file.')
        return uploaded_file
