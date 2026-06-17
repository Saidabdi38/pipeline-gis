from django.db import models
from django.contrib.auth.models import User
from decimal import Decimal


class MainLine(models.Model):
    name = models.CharField(max_length=100, unique=True)
    description = models.TextField(blank=True)

    def __str__(self):
        return self.name


class Xaafad(models.Model):
    name = models.CharField(max_length=100, unique=True)
    description = models.TextField(blank=True)

    def __str__(self):
        return self.name




class Borehole(models.Model):
    name = models.CharField(max_length=100, unique=True)
    description = models.TextField(blank=True)
    latitude = models.DecimalField(max_digits=10, decimal_places=7, null=True, blank=True)
    longitude = models.DecimalField(max_digits=10, decimal_places=7, null=True, blank=True)
    accuracy = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True, help_text='GPS accuracy in meters')
    sequence = models.PositiveIntegerField(default=1)
    captured_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True)
    captured_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)
    map_marker_color = models.CharField(max_length=20, blank=True, help_text='Borehole-specific marker color. Empty uses global setting.')
    map_marker_radius = models.PositiveIntegerField(null=True, blank=True, help_text='Borehole-specific marker size. Empty uses global setting.')

    class Meta:
        ordering = ['name']

    def __str__(self):
        return self.name


class Point(models.Model):
    name = models.CharField(max_length=100, unique=True)
    description = models.TextField(blank=True)
    main_line = models.ForeignKey(MainLine, on_delete=models.SET_NULL, null=True, blank=True, related_name='points')
    updated_at = models.DateTimeField(auto_now=True)
    map_marker_color = models.CharField(max_length=20, blank=True, help_text='Point-specific marker color. Empty uses global setting.')
    map_marker_radius = models.PositiveIntegerField(null=True, blank=True, help_text='Point-specific marker size. Empty uses global setting.')

    class Meta:
        ordering = ['name']

    def __str__(self):
        return self.name


class PointGPS(models.Model):
    point = models.ForeignKey(Point, on_delete=models.CASCADE, related_name='gps_points')
    latitude = models.DecimalField(max_digits=10, decimal_places=7)
    longitude = models.DecimalField(max_digits=10, decimal_places=7)
    accuracy = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True, help_text='GPS accuracy in meters')
    sequence = models.PositiveIntegerField(default=1)
    captured_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True)
    captured_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['point', 'sequence']
        verbose_name = 'Point GPS'
        verbose_name_plural = 'Point GPS Points'

    def __str__(self):
        return f'{self.point.name} - GPS {self.sequence}'


class Pipeline(models.Model):
    STATUS_CHOICES = [
        ('active', 'Active'),
        ('maintenance', 'Maintenance'),
        ('damaged', 'Damaged'),
        ('inactive', 'Inactive'),
    ]

    name = models.CharField(max_length=100)
    description = models.TextField(blank=True)
    main_line = models.ForeignKey(MainLine, on_delete=models.SET_NULL, null=True, blank=True)
    xaafad = models.ForeignKey(Xaafad, on_delete=models.SET_NULL, null=True, blank=True)
    length = models.DecimalField(max_digits=12, decimal_places=2, default=0, help_text='Pipeline length in meters')
    register_date = models.DateField()
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='active')
    label_offset_x=models.IntegerField(default=0)
    label_offset_y=models.IntegerField(default=0)
    label_repeat_count = models.PositiveIntegerField(default=0, help_text='Line-specific label repeat count. 0 uses the global map setting.')
    map_label_font_size = models.PositiveIntegerField(null=True, blank=True, help_text='Line-specific label font size. Empty uses global setting.')
    map_label_text_color = models.CharField(max_length=20, blank=True, help_text='Line-specific label text color. Empty uses global setting.')
    map_label_background_color = models.CharField(max_length=20, blank=True, help_text='Line-specific label background color. Empty uses global setting.')
    map_label_background_opacity = models.DecimalField(max_digits=3, decimal_places=2, null=True, blank=True, help_text='Line-specific label background opacity. Empty uses global setting.')
    map_line_color = models.CharField(max_length=20, blank=True, help_text='Line-specific pipeline line color. Empty uses status/global color.')
    map_line_weight = models.PositiveIntegerField(null=True, blank=True, help_text='Line-specific pipeline line thickness. Empty uses global setting.')
    map_gps_point_color = models.CharField(max_length=20, blank=True, help_text='Line-specific pipeline GPS point color. Empty uses global setting.')
    map_gps_point_radius = models.PositiveIntegerField(null=True, blank=True, help_text='Line-specific GPS point size. Empty uses global setting.')

    def __str__(self):
        return self.name


class PipelinePoint(models.Model):
    pipeline = models.ForeignKey(Pipeline, on_delete=models.CASCADE, related_name='points')
    point_name = models.CharField(max_length=100, blank=True)
    latitude = models.DecimalField(max_digits=10, decimal_places=7)
    longitude = models.DecimalField(max_digits=10, decimal_places=7)
    accuracy = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True, help_text='GPS accuracy in meters')
    sequence = models.PositiveIntegerField(default=1)
    captured_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True)
    captured_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['pipeline', 'sequence']

    def __str__(self):
        return f'{self.pipeline.name} - Point {self.sequence}'


class PipelineIssue(models.Model):
    ISSUE_TYPES = [
        ('leak', 'Leak'),
        ('broken_pipe', 'Broken Pipe'),
        ('low_pressure', 'Low Pressure'),
        ('blockage', 'Blockage'),
        ('illegal_connection', 'Illegal Connection'),
        ('valve_problem', 'Valve Problem'),
    ]
    STATUS_CHOICES = [
        ('reported', 'Reported'),
        ('in_progress', 'In Progress'),
        ('resolved', 'Resolved'),
    ]

    pipeline = models.ForeignKey(Pipeline, on_delete=models.CASCADE, related_name='issues')
    issue_type = models.CharField(max_length=30, choices=ISSUE_TYPES)
    latitude = models.DecimalField(max_digits=10, decimal_places=7)
    longitude = models.DecimalField(max_digits=10, decimal_places=7)
    accuracy = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True)
    description = models.TextField(blank=True)
    photo = models.ImageField(upload_to='pipeline_issues/', blank=True, null=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='reported')
    reported_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True)
    reported_date = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f'{self.pipeline.name} - {self.get_issue_type_display()}'


class MaintenanceTask(models.Model):
    STATUS_CHOICES = [
        ('pending', 'Pending'),
        ('assigned', 'Assigned'),
        ('done', 'Done'),
    ]

    pipeline = models.ForeignKey(Pipeline, on_delete=models.CASCADE, related_name='maintenance_tasks')
    issue = models.ForeignKey(PipelineIssue, on_delete=models.SET_NULL, null=True, blank=True)
    assigned_to = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True)
    action_taken = models.TextField(blank=True)
    cost = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='pending')
    task_date = models.DateField()

    def __str__(self):
        return f'{self.pipeline.name} - {self.status}'


class MapStyleConfig(models.Model):
    name = models.CharField(max_length=60, default='Default Map Style')
    label_font_size = models.PositiveIntegerField(default=9, help_text='Pipeline name label font size in pixels')
    label_text_color = models.CharField(max_length=20, default='#000000')
    label_background_color = models.CharField(max_length=20, default='#ffffff')
    label_background_opacity = models.DecimalField(max_digits=3, decimal_places=2, default=Decimal('0.58'))
    label_repeat_count = models.PositiveIntegerField(default=1, help_text='How many times each pipeline name should appear on the map')
    active_line_color = models.CharField(max_length=20, default='#2563eb')
    maintenance_line_color = models.CharField(max_length=20, default='#f59e0b')
    damaged_line_color = models.CharField(max_length=20, default='#dc2626')
    inactive_line_color = models.CharField(max_length=20, default='#64748b')
    line_weight = models.PositiveIntegerField(default=4, help_text='Default main-line thickness. Sublines use 2 when no specific thickness is saved.')
    gps_point_color = models.CharField(max_length=20, default='#0f766e')
    gps_point_radius = models.PositiveIntegerField(default=3)
    borehole_marker_color = models.CharField(max_length=20, default='#0f766e')
    borehole_marker_radius = models.PositiveIntegerField(default=7)
    point_marker_color = models.CharField(max_length=20, default='#7c3aed')
    point_marker_radius = models.PositiveIntegerField(default=6)
    issue_color = models.CharField(max_length=20, default='#dc2626')
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'Map Style Configuration'
        verbose_name_plural = 'Map Style Configuration'

    def __str__(self):
        return self.name

    @classmethod
    def get_solo(cls):
        obj, _created = cls.objects.get_or_create(pk=1, defaults={'name': 'Default Map Style'})
        return obj

    def as_dict(self):
        return {
            'label_font_size': self.label_font_size,
            'label_text_color': '#000000' if (self.label_text_color or '').lower() == '#0f766e' else (self.label_text_color or '#000000'),
            'label_background_color': self.label_background_color,
            'label_background_opacity': float(self.label_background_opacity),
            'label_repeat_count': self.label_repeat_count,
            'active_line_color': self.active_line_color,
            'maintenance_line_color': self.maintenance_line_color,
            'damaged_line_color': self.damaged_line_color,
            'inactive_line_color': self.inactive_line_color,
            'line_weight': self.line_weight,
            'gps_point_color': self.gps_point_color,
            'gps_point_radius': self.gps_point_radius,
            'borehole_marker_color': self.borehole_marker_color,
            'borehole_marker_radius': self.borehole_marker_radius,
            'point_marker_color': self.point_marker_color,
            'point_marker_radius': self.point_marker_radius,
            'issue_color': self.issue_color,
        }
