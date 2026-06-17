from django.contrib import admin
from .models import MainLine, Xaafad, Borehole, Pipeline, PipelinePoint, PipelineIssue, MaintenanceTask, MapStyleConfig

class PipelinePointInline(admin.TabularInline):
    model = PipelinePoint
    extra = 1

@admin.register(Pipeline)
class PipelineAdmin(admin.ModelAdmin):
    list_display = ('name', 'main_line', 'length', 'register_date', 'status')
    search_fields = ('name', 'description')
    list_filter = ('status', 'main_line')
    inlines = [PipelinePointInline]

admin.site.register(MainLine)
admin.site.register(Xaafad)
admin.site.register(PipelinePoint)
admin.site.register(PipelineIssue)
admin.site.register(MaintenanceTask)

admin.site.register(MapStyleConfig)

admin.site.register(Borehole)
